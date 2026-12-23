// IBKL prototype server: serves the web app and runs game rooms over WebSocket.
//
//   http://localhost:3000   for testing on this computer (camera works on localhost)
//   https://<LAN-IP>:3443   for phones on the same Wi-Fi (camera needs HTTPS)

import express from 'express';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import selfsigned from 'selfsigned';
import { Room } from './game.js';
import { createLogger, cleanDiag } from './playtest-log.js';
import { WEAPONS } from '../public/js/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTTP_PORT = Number(process.env.PORT || 3000);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 3443);
const TICK_MS = 100;
const EMPTY_ROOM_TTL_MS = 10 * 60 * 1000;

// ---------- static web app ----------

const app = express();
app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'] }));
app.use('/vendor/aruco', express.static(path.join(ROOT, 'node_modules/js-aruco2/src')));
// Body mode: MediaPipe runtime + pose model, served locally so phones need no internet.
app.use('/vendor/mediapipe', express.static(path.join(ROOT, 'node_modules/@mediapipe/tasks-vision'), { maxAge: '7d' }));
app.use('/models', express.static(path.join(ROOT, 'public/models'), { maxAge: '7d' }));
app.get('/healthz', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

// ---------- rooms ----------

const rooms = new Map();   // code -> Room
const sockets = new Map(); // pid -> ws (one live socket per player)
const log = process.env.NO_LOG ? () => {} : createLogger(path.join(ROOT, 'logs'));

function getRoom(code) {
  let room = rooms.get(code);
  if (!room) {
    room = new Room(code, {
      log,
      send: (pid, msg) => sendTo(sockets.get(pid), msg),
      broadcast: (msg) => {
        for (const p of room.players.values()) if (p.connected) sendTo(sockets.get(p.pid), msg);
      },
    });
    rooms.set(code, room);
  }
  return room;
}

function sendTo(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

setInterval(() => {
  const t = Date.now();
  for (const [code, room] of rooms) {
    room.tick();
    if (room.isEmpty() && room.emptySince && t - room.emptySince > EMPTY_ROOM_TTL_MS) rooms.delete(code);
  }
}, TICK_MS);

function normalizeCode(code) {
  const c = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  return c.length >= 3 ? c : null;
}

function attachWebSocket(server) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 });

  wss.on('connection', (ws) => {
    let pid = null;
    let room = null;
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg.t !== 'string') return;

      if (msg.t === 'ping') return sendTo(ws, { t: 'pong', ts: msg.ts, serverNow: Date.now() });

      if (msg.t === 'join') {
        const code = normalizeCode(msg.room);
        if (!code) return sendTo(ws, { t: 'error', msg: 'Room code must be 3–6 letters or numbers.' });
        if (room && pid) room.disconnect(pid);
        const r = getRoom(code);
        const res = r.join({ pid: msg.pid, name: msg.name, badge: msg.badge, device: cleanDiag(msg.device) });
        if (res.error) return sendTo(ws, { t: 'error', msg: res.error, fatal: true });
        // Replace an older socket for the same player (e.g. page reload).
        const old = sockets.get(msg.pid);
        if (old && old !== ws) { old.replaced = true; old.close(4000, 'replaced'); }
        pid = msg.pid;
        room = r;
        sockets.set(pid, ws);
        sendTo(ws, { t: 'joined', pid, badge: res.player.badge, room: r.publicState(), you: r.privateState(res.player) });
        return;
      }

      if (!room || !pid) return;
      switch (msg.t) {
        case 'start': return room.start(pid);
        case 'lobby': return room.backToLobby(pid);
        case 'fire': return room.fire(pid, { weapon: msg.weapon, hit: msg.hit, diag: cleanDiag(msg.diag) });
        case 'reload': return room.reload(pid, msg.source === 'tilt' ? 'tilt' : 'button');
        case 'diag': return room.diag(pid, cleanDiag(msg.diag));
        case 'settings': return room.setSettings(pid, { mode: msg.mode, teams: msg.teams });
        case 'team': return room.setTeam(pid, msg.team);
        case 'signature': return room.setSignature(pid, msg.target, msg.sig);
        case 'switch': return WEAPONS[msg.weapon] && room.switchWeapon(pid, msg.weapon);
        case 'leave': room.disconnect(pid); room = null; sockets.delete(pid); pid = null; return;
      }
    });

    ws.on('close', () => {
      if (ws.replaced || !pid) return;
      if (sockets.get(pid) === ws) sockets.delete(pid);
      room?.disconnect(pid);
    });
  });

  // Drop sockets whose phone went to sleep or lost signal.
  const hb = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 10000);
  wss.on('close', () => clearInterval(hb));
  // Listen errors are reported once, by the HTTP server (see onListenError).
  wss.on('error', () => {});
}

// ---------- HTTPS certificate for phones on the LAN ----------

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}

async function loadOrCreateCert(ips) {
  const dir = path.join(ROOT, '.cert');
  const keyFile = path.join(dir, 'key.pem');
  const certFile = path.join(dir, 'cert.pem');
  const metaFile = path.join(dir, 'ips.json');
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    if (JSON.stringify(meta.ips) === JSON.stringify(ips) && Date.now() < meta.expires) {
      return { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) };
    }
  } catch { /* create a new one */ }

  const notAfterDate = new Date(Date.now() + 180 * 24 * 3600 * 1000);
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'ibkl.local' }], {
    keySize: 2048,
    algorithm: 'sha256',
    notAfterDate,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' },
          ...ips.map((ip) => ({ type: 7, ip })),
        ],
      },
    ],
  });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(keyFile, pems.private);
  fs.writeFileSync(certFile, pems.cert);
  fs.writeFileSync(metaFile, JSON.stringify({ ips, expires: notAfterDate.getTime() - 86400000 }));
  return { key: pems.private, cert: pems.cert };
}

// ---------- start ----------

// Plain-language message instead of a stack trace when a port is taken.
function onListenError(port) {
  return (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n  The game server is already running (port ${port} is in use).`);
      console.error('  Use the one that is running, or close its window (or press Ctrl+C in it) and try again.');
      console.error(`  Check it at http://localhost:${HTTP_PORT}/healthz\n`);
    } else {
      console.error(`\n  Could not start the server on port ${port}: ${err.message}\n`);
    }
    process.exit(1);
  };
}

const httpServer = http.createServer(app);
httpServer.on('error', onListenError(HTTP_PORT));
attachWebSocket(httpServer);
httpServer.listen(HTTP_PORT, () => {
  console.log(`\n  IBKL prototype running\n`);
  console.log(`  This computer:  http://localhost:${HTTP_PORT}`);
});

const ips = lanAddresses();
const tls = await loadOrCreateCert(ips);
const httpsServer = https.createServer(tls, app);
attachWebSocket(httpsServer);

// The phone port accepts both https:// and a mistyped http://. Browsers
// often use http:// when the address is typed without it, and an HTTPS-only
// port then just hangs up ("didn't send any data"). We look at the first
// byte: 0x16 starts a TLS handshake (real HTTPS); anything else is plain
// HTTP and gets redirected to the https:// address.
const redirect = http.createServer((req, res) => {
  const host = (req.headers.host || `localhost:${HTTPS_PORT}`).replace(/[^\w.:[\]-]/g, '');
  res.writeHead(301, { Location: `https://${host}${req.url}` });
  res.end();
});
const phonePort = net.createServer((socket) => {
  socket.once('data', (first) => {
    socket.pause();
    socket.unshift(first);
    (first[0] === 0x16 ? httpsServer : redirect).emit('connection', socket);
    process.nextTick(() => socket.resume());
  });
  socket.on('error', () => {});
});
phonePort.on('error', onListenError(HTTPS_PORT));
phonePort.listen(HTTPS_PORT, () => {
  for (const ip of ips) console.log(`  Phones (Wi-Fi): https://${ip}:${HTTPS_PORT}`);
  console.log(`  Print badges:   http://localhost:${HTTP_PORT}/markers`);
  if (!process.env.NO_LOG) console.log('  Playtest log:   logs/  (summarise with: npm run report)');
  console.log('');
  console.log('  Phones will show a certificate warning the first time: tap');
  console.log('  "Advanced" → "Proceed" (Android) or "Show details" → "visit this website" (iPhone).\n');
});

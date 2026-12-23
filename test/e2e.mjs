// End-to-end check against a running server (npm start): two players join a
// room over WebSocket, the host starts, one eliminates the other.
// Usage: node test/e2e.mjs [ws://localhost:3000/ws]
import WebSocket from 'ws';
import assert from 'node:assert/strict';

const URL = process.argv[2] || 'ws://localhost:3000/ws';
const ROOM = 'E2E' + Math.floor(Math.random() * 900 + 100);

function client(pid, name, badge) {
  const ws = new WebSocket(URL, { rejectUnauthorized: false });
  const inbox = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    inbox.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  const c = {
    ws, inbox,
    send: (m) => ws.send(JSON.stringify(m)),
    wait: (pred, ms = 3000) => new Promise((resolve, reject) => {
      const hit = inbox.find(pred);
      if (hit) return resolve(hit);
      const w = { pred, resolve };
      waiters.push(w);
      setTimeout(() => reject(new Error(`${name}: timed out waiting`)), ms);
    }),
  };
  c.ready = new Promise((r) => ws.on('open', () => { c.send({ t: 'join', pid, name, badge, room: ROOM }); r(); }));
  return c;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const a = client('e2e-alice-000001', 'Alice', 1);
await a.ready;
await a.wait((m) => m.t === 'joined');
const b = client('e2e-bobby-000002', 'Bob', 2);
await b.ready;
const jb = await b.wait((m) => m.t === 'joined');
assert.equal(jb.room.players.length, 2);
console.log('  ok  two players joined room', ROOM);

const dup = client('e2e-carol-000003', 'Carol', 2);
await dup.ready;
const err = await dup.wait((m) => m.t === 'error');
assert.match(err.msg, /taken/);
dup.ws.close();
console.log('  ok  duplicate badge rejected:', err.msg);

a.send({ t: 'start' });
await b.wait((m) => m.t === 'event' && m.kind === 'start');
console.log('  ok  host started match');

await sleep(2600); // spawn protection
a.send({ t: 'switch', weapon: 'shotgun' });
await sleep(50);
a.send({ t: 'fire', weapon: 'shotgun', hit: { badge: 2, size: 0.2 } });
const hit = await b.wait((m) => m.t === 'event' && m.kind === 'hit');
console.log(`  ok  Bob hit for ${hit.dmg}, hp ${hit.hp}`);
await sleep(850);
a.send({ t: 'fire', weapon: 'shotgun', hit: { badge: 2, size: 0.2 } });
const kill = await a.wait((m) => m.t === 'event' && m.kind === 'kill');
assert.equal(kill.target, 'e2e-bobby-000002');
console.log('  ok  Bob eliminated by Alice');

a.send({ t: 'reload' });
const you = await a.wait((m) => m.t === 'you' && m.you.reloadingUntil > 0);
await a.wait((m) => m.t === 'you' && m.you.reloadingUntil === 0 && m.you.ammo.shotgun.mag === 5, 4000);
console.log('  ok  reload completed on server (', you.you.ammo.shotgun.reserve, 'reserve before )');

a.ws.close(); b.ws.close();
console.log('\nend-to-end passed');
process.exit(0);

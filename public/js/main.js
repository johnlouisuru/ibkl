import { GAME, WEAPONS, WEAPON_ORDER, BODY } from './config.js';
import { findTarget, aimOffset, coverTransform, scalePolygon, centroid } from './geometry.js';
import { zoneAt, bodySizeRatio, identify, averageSignatures, badgeOnPerson, teamFromShirt, SKELETON } from './body.js';
import { PoseTracker } from './pose.js';
import { Vision } from './vision.js';
import { Net } from './net.js';
import { TiltReload } from './tilt.js';
import { sfx, unlockAudio } from './audio.js';
import { GUN_SVG, GUN_COLOR } from './guns.js';

const $ = (id) => document.getElementById(id);

// ---------- persistence ----------

const store = {
  get(k, d = '') { try { return localStorage.getItem('ibkl.' + k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ibkl.' + k, v); } catch { /* private mode */ } },
};

// Per-tab player id: survives a page reload (so you rejoin with your stats)
// but two tabs on one computer count as two players, which helps testing.
function getPid() {
  let pid = sessionStorage.getItem('ibkl.pid');
  if (!pid) {
    pid = (crypto.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/-/g, '');
    sessionStorage.setItem('ibkl.pid', pid);
  }
  return pid;
}

// ---------- state ----------

const S = {
  pid: getPid(),
  badge: null,
  room: null,          // public room state from server
  ammo: null,          // { pistol: {mag, reserve}, ... } predicted locally
  weapon: 'pistol',
  reloadEnd: 0,        // server time when the current reload finishes (0 = none)
  reloadDur: 1,
  lastFire: 0,
  firing: false,
  lock: null,          // what a shot would hit: { kind: 'badge', id, size } or { kind: 'body', pid, zone, size, who }
  aim: null,           // body under the crosshair even if not shootable (ally / unidentified)
  people: [],          // bodies in view with identity: [{ zones, sig, who }]
  scan: null,          // outfit scan in progress: { pid, samples: [], startedAt }
  joined: false,
  facingDown: false,
  killedBy: null,
  tempHint: null,
  menuOpen: false,
  debug: false,
};

const video = $('cam');
const overlay = $('overlay');
const octx = overlay.getContext('2d');
const vision = new Vision(video);
const pose = new PoseTracker(video);
const net = new Net({ onMessage, onStatus });
const tilt = new TiltReload({
  onReload: () => requestReload('tilt'),
  onDownChange: (down) => { S.facingDown = down; $('gun').classList.toggle('down', down); },
});

const me = () => S.room?.players.find((p) => p.pid === S.pid);
const byPid = (pid) => S.room?.players.find((p) => p.pid === pid);
const byBadge = (b) => S.room?.players.find((p) => p.badge === b && p.connected);
const nameOf = (pid) => byPid(pid)?.name ?? '???';
const phase = () => S.room?.phase ?? 'lobby';
const reloading = () => S.reloadEnd > 0;
const bodyMode = () => S.room?.settings?.mode === 'body';
const teams = () => !!S.room?.settings?.teams;
const isAlly = (p) => teams() && !!p && p.pid !== S.pid && p.team === me()?.team;
const others = () => (S.room?.players ?? []).filter((p) => p.connected && p.pid !== S.pid);
const TEAM_COLOR = { red: '#ff4d5e', blue: '#3d8bff' };

// ---------- join screen ----------

function initJoin() {
  const sel = $('in-badge');
  for (let b = GAME.minBadge; b <= GAME.maxBadge; b++) {
    const o = document.createElement('option');
    o.value = b;
    o.textContent = `Badge #${b}`;
    sel.appendChild(o);
  }
  const params = new URLSearchParams(location.search);
  $('in-name').value = store.get('name');
  $('in-room').value = (params.get('room') || store.get('room')).toUpperCase();
  sel.value = store.get('badge', '1');
  $('in-lefty').checked = store.get('lefty') === '1';
  document.body.classList.toggle('lefty', $('in-lefty').checked);

  $('btn-newroom').onclick = () => {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    $('in-room').value = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join('');
  };
  $('in-lefty').onchange = (e) => document.body.classList.toggle('lefty', e.target.checked);
  $('join-form').onsubmit = (e) => { e.preventDefault(); join(); };
}

async function join() {
  const name = $('in-name').value.trim();
  const room = $('in-room').value.trim().toUpperCase();
  const badge = Number($('in-badge').value);
  const lefty = $('in-lefty').checked;
  if (!name || room.length < 3) { $('join-error').textContent = 'Enter your name and a room code (3+ letters).'; return; }
  store.set('name', name); store.set('room', room); store.set('badge', badge); store.set('lefty', lefty ? '1' : '0');
  $('opt-lefty').checked = lefty;

  // Everything that needs the tap gesture happens before the first await.
  unlockAudio();
  const tiltReady = tilt.enable();
  document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});

  const btn = $('btn-join');
  btn.disabled = true;
  btn.textContent = 'Starting camera…';
  $('join-error').textContent = '';
  try {
    if (!vision.stream) await vision.startCamera();
  } catch (err) {
    btn.disabled = false;
    btn.textContent = 'Join game';
    $('join-error').textContent = err.name === 'NotAllowedError'
      ? 'Camera permission was denied. Allow camera access for this site and try again.'
      : `Could not start the camera: ${err.message || err}`;
    return;
  }
  S.tiltGranted = await tiltReady;
  keepAwake();
  if (!vision.running) vision.startDetection();
  btn.textContent = 'Connecting…';
  net.connect({ t: 'join', pid: S.pid, room, name, badge, device: deviceDiag() });
}

// Phone/camera health for the playtest log (no images, no location).
function deviceDiag() {
  return {
    ua: navigator.userAgent,
    camW: video.videoWidth, camH: video.videoHeight,
    scanW: vision.latest.width, scanH: vision.latest.height,
    fps: vision.fps, detectMs: vision.detectMs, rtt: net.rtt,
    longRange: vision.longRange, tilt: tilt.available || !!S.tiltGranted,
  };
}

setInterval(() => { if (S.joined) net.send({ t: 'diag', diag: deviceDiag() }); }, 20000);

function showGame() {
  $('screen-join').classList.add('hidden');
  $('hud').classList.remove('hidden');
  const b = $('btn-join');
  b.disabled = false;
  b.textContent = 'Join game';
  history.replaceState(null, '', `/?room=${S.room.code}`);
}

function backToJoin(msg) {
  S.joined = false;
  net.close();
  $('hud').classList.add('hidden');
  $('screen-join').classList.remove('hidden');
  $('btn-join').disabled = false;
  $('btn-join').textContent = 'Join game';
  $('join-error').textContent = msg || '';
}

// ---------- network ----------

function onStatus(status) {
  const el = $('net-status');
  el.classList.toggle('on', S.joined && status !== 'online');
  el.textContent = status === 'reconnecting' ? 'Connection lost · reconnecting…' : 'Connecting…';
}

function onMessage(msg) {
  switch (msg.t) {
    case 'joined':
      S.joined = true;
      S.badge = msg.badge;
      S.room = msg.room;
      applyYou(msg.you, true);
      showGame();
      ensurePose();
      renderAll();
      break;
    case 'state': {
      const prev = me();
      const wasScanned = new Map((S.room?.players ?? []).map((p) => [p.pid, p.scanned]));
      S.room = msg.room;
      const now = me();
      if (prev?.alive && now && !now.alive) onDeath();
      if (now?.scanned && wasScanned.get(S.pid) === false) toast('You were scanned ✓');
      ensurePose();
      renderAll();
      break;
    }
    case 'you':
      applyYou(msg.you);
      break;
    case 'event':
      onEvent(msg);
      break;
    case 'error':
      if (msg.fatal) backToJoin(msg.msg);
      else toast(msg.msg);
      break;
  }
}

function applyYou(you, silent = false) {
  const wasReloading = reloading();
  S.ammo = you.ammo;
  S.weapon = you.weapon;
  S.reloadEnd = you.reloadingUntil;
  if (S.reloadEnd) S.reloadDur = WEAPONS[S.weapon].reloadMs;
  if (wasReloading && !S.reloadEnd && !silent) sfx.reloadDone();
  renderWeapons();
}

function onEvent(e) {
  const mine = (pid) => pid === S.pid;
  switch (e.kind) {
    case 'start':
      sfx.start();
      $('feed').innerHTML = '';
      banner('FIGHT!', '', 1500);
      break;
    case 'hit':
      if (mine(e.by)) {
        hitmarker(true);
        sfx.hit();
        if (e.zone === 'head') { sfx.hit(); setTempHint('HEADSHOT ×2', 700); }
      }
      if (mine(e.target)) hurt(e.by, e.dmg);
      break;
    case 'kill':
      addFeed(e.by, e.target, e.weapon, e.zone);
      if (mine(e.by)) {
        hitmarker(true);
        sfx.kill();
        banner(`${e.zone === 'head' ? 'HEADSHOT! ' : ''}ELIMINATED ${nameOf(e.target).toUpperCase()}`, 'kill', 1400);
      }
      if (mine(e.target)) { S.killedBy = e.by; flashVignette(); }
      break;
    case 'respawn':
      if (mine(e.pid)) { banner('BACK IN THE FIGHT', '', 1200); sfx.reloadDone(); }
      break;
    case 'shielded':
      sfx.shielded();
      setTempHint('SPAWN SHIELD — WAIT A MOMENT', 900);
      break;
    case 'end':
      banner(e.reason === 'killLimit' ? 'KILL LIMIT REACHED' : 'TIME!', '', 1600);
      sfx.start();
      break;
  }
}

function onDeath() {
  S.firing = false;
  sfx.death();
  $('gun').classList.add('dead');
}

// ---------- combat ----------

function tryFire() {
  if (!S.joined || !S.ammo || phase() === 'ended' || S.menuOpen || S.scan) return;
  const m = me();
  if (!m || !m.alive) return;
  const w = WEAPONS[S.weapon];
  const now = performance.now();
  if (now - S.lastFire < w.fireDelayMs) return;
  if (reloading()) return;

  const a = S.ammo[S.weapon];
  if (a.mag <= 0) {
    if (now - (S.emptyAt || 0) > 350) { sfx.empty(); S.emptyAt = now; }
    return;
  }
  S.lastFire = now;
  a.mag -= 1;

  sfx.fire(S.weapon);
  muzzleFlash();

  const t = S.lock;
  const v = vision.current(250);
  const diag = {
    fps: vision.fps,
    age: performance.now() - vision.latest.at,          // how old the badge scan was
    seen: v.markers.filter((mk) => validBadge(mk.id)).length,
    near: t ? null : aimOffset(v.markers, v.width, v.height, w.hitbox, validBadge),
    locked: !!t,
  };
  if (bodyMode()) {
    Object.assign(diag, {
      poseFps: pose.fps, poseMs: pose.ms, people: S.people.length, delegate: pose.delegate || undefined,
      bodyAim: !!S.aim, aimZone: S.aim?.zone, friendly: !!S.aim?.ally,
      unidentified: !!S.aim && !S.aim.target,
      score: S.aim?.person.who.score, margin: S.aim?.person.who.margin,
    });
  }
  const size = t ? Math.round(t.size * 10000) / 10000 : 0;
  const hit = !t ? null
    : t.kind === 'body'
      ? { pid: t.pid, zone: t.zone, size, method: t.who.method }
      : { badge: t.id, size, method: 'badge' };
  net.send({ t: 'fire', weapon: S.weapon, hit, diag });
  if (t) {
    hitmarker(false);
    if (phase() === 'lobby') sfx.hit(); // practice feedback; no damage in lobby
  }
  renderAmmo();
}

function requestReload(source) {
  if (!S.joined || !S.ammo || reloading()) return;
  const m = me();
  if (!m || !m.alive || phase() === 'ended') return;
  const w = WEAPONS[S.weapon];
  const a = S.ammo[S.weapon];
  if (a.mag >= w.magSize) { if (source === 'button') toast('Magazine is full'); return; }
  if (a.reserve <= 0) { setTempHint('NO SPARE AMMO — SWITCH WEAPON', 1200); return; }
  S.reloadEnd = net.serverNow() + w.reloadMs; // predicted; server confirms
  S.reloadDur = w.reloadMs;
  S.firing = false;
  sfx.reloadStart();
  net.send({ t: 'reload', source: source === 'tilt' ? 'tilt' : 'button' });
}

function switchWeapon(id) {
  if (!WEAPONS[id] || id === S.weapon || !S.joined) return;
  S.weapon = id;
  S.reloadEnd = 0;
  S.firing = false;
  S.lastFire = performance.now() - WEAPONS[id].fireDelayMs + 250; // short swap delay
  sfx.swap();
  net.send({ t: 'switch', weapon: id });
  renderWeapons();
}

// Which badges can be shot right now.
function validBadge(id) {
  if (id === S.badge) return false;
  const p = byBadge(id);
  if (isAlly(p)) return false;
  if (phase() === 'lobby') return id >= GAME.minBadge && id <= GAME.maxBadge; // practice on any badge
  return !!p && p.alive;
}

// ---------- body mode ----------

function ensurePose() {
  if (!bodyMode() || pose.loading || pose.ready) return;
  toast('Loading body detection…');
  pose.load()
    .then(() => toast(`Body detection ready (${pose.delegate})`))
    .catch(() => toast('Body detection could not start on this phone. Badges still work.'));
}

// Who is this body? Badge on them beats outfit match beats "only opponent".
function whoIs(person, markers) {
  for (const m of markers) {
    const p = byBadge(m.id);
    if (p && p.pid !== S.pid && badgeOnPerson(person.zones, m.corners)) return { pid: p.pid, method: 'badge', score: 1, margin: 1 };
  }
  const cands = others();
  // Red vs Blue: the shirt colour says which team; we then only need to
  // tell apart the players *on that team* (nobody, if there's just one).
  const shirt = teams() ? teamFromShirt(person.sig) : null;
  if (shirt) {
    const mine = shirt === me()?.team;
    const squad = cands.filter((p) => p.team === shirt);
    const base = { shirt, ally: mine, score: 0, margin: 0 };
    if (squad.length === 1) return { ...base, pid: squad[0].pid, method: 'team', score: 1, margin: 1 };
    if (person.sig && squad.length) {
      const r = identify(person.sig, squad.map((p) => ({ pid: p.pid, signature: p.signature })));
      if (r.pid) return { ...base, ...r, method: 'outfit' };
      return { ...base, ...r, pid: null, method: null };
    }
    return { ...base, pid: null, method: null };
  }
  // Only one possible opponent: any body is them.
  const foes = cands.filter((p) => !isAlly(p));
  if (foes.length === 1 && !teams()) return { pid: foes[0].pid, method: 'solo', score: 0, margin: 0 };
  let res = { pid: null, score: 0, margin: 0 };
  if (person.sig && cands.length) {
    res = identify(person.sig, cands.map((p) => ({ pid: p.pid, signature: p.signature })));
    if (res.pid) return { ...res, method: 'outfit' };
  }
  return { ...res, pid: null, method: null };
}

function updatePeople() {
  const v = vision.current(300);
  S.people = pose.current(300).map((person) => ({ ...person, who: whoIs(person, v.markers) }));
}

// The body under the crosshair (closest person first).
function bodyAim() {
  const aim = { x: vision.frameW / 2, y: vision.frameH / 2 };
  const forgive = BODY.forgive[S.weapon] ?? 1;
  const sorted = [...S.people].sort((a, b) => b.zones.scale - a.zones.scale);
  for (const person of sorted) {
    const zone = zoneAt(person.zones, aim, forgive);
    if (!zone) continue;
    const target = person.who.pid ? byPid(person.who.pid) : null;
    const ally = isAlly(target) || !!person.who.ally;
    const shootable = !!target && !ally && (phase() === 'lobby' || target.alive);
    return { person, zone, target, ally, shootable, size: bodySizeRatio(person.zones, vision.frameW, vision.frameH) };
  }
  return null;
}

// Outfit scan: point at a player, collect a dozen good frames, average.
function startScan(pid) {
  if (!pose.ready) { toast(pose.error ? 'Body detection is unavailable on this phone.' : 'Body detection is still loading…'); return; }
  S.scan = { pid, samples: [], startedAt: performance.now() };
  $('scan-name').textContent = nameOf(pid);
  renderAll();
}

function stopScan(message) {
  S.scan = null;
  if (message) toast(message);
  renderAll();
}

function updateScan() {
  const sc = S.scan;
  if (!sc) return;
  const aim = { x: vision.frameW / 2, y: vision.frameH / 2 };
  const person = [...pose.current(200)].sort((a, b) => b.zones.scale - a.zones.scale)
    .find((p) => zoneAt(p.zones, aim, 1.2));
  let tip = 'Put the crosshair on their chest, whole body in view';
  if (person) {
    if (!person.sig) tip = 'Step back: upper body must be in view';
    else {
      // Shirt colours are enough; trousers make the match stronger.
      if (pose.at !== sc.lastAt) {
        sc.lastAt = pose.at;
        sc.samples.push(person.sig);
      }
      tip = person.sig.lower ? 'Hold still…' : 'Hold still… (step back to include legs: better match)';
    }
  }
  $('scan-tip').textContent = tip;
  $('scan-bar').style.width = `${(100 * sc.samples.length) / BODY.scanSamples}%`;
  if (sc.samples.length >= BODY.scanSamples) {
    const sig = averageSignatures(sc.samples);
    net.send({ t: 'signature', target: sc.pid, sig });
    sfx.reloadDone();
    const shirt = teamFromShirt(sig), who = byPid(sc.pid);
    stopScan(teams() && who?.team && shirt !== who.team
      ? `${nameOf(sc.pid)} scanned ✓ but their top looks ${shirt ? shirt.toUpperCase() : 'neither red nor blue'}, and they're on ${who.team.toUpperCase()}`
      : `${nameOf(sc.pid)} scanned ✓`);
  } else if (performance.now() - sc.startedAt > 20000) {
    stopScan("Couldn't get a clear view. Try again 2–4 m away, in even light.");
  }
}

// ---------- per-frame loop ----------

function frame() {
  requestAnimationFrame(frame);
  if (!S.joined) return;

  const v = vision.current(250);
  if (bodyMode() && pose.ready && pose.tick(vision.frameW, vision.frameH)) updatePeople();
  if (!bodyMode() || !pose.ready) S.people = [];
  if (S.scan) updateScan();

  // Body under the crosshair wins; a badge lock is the fallback (and the
  // only option in badge mode).
  S.aim = me()?.alive && bodyMode() ? bodyAim() : null;
  const badge = me()?.alive ? findTarget(v.markers, v.width, v.height, WEAPONS[S.weapon].hitbox, validBadge) : null;
  if (S.aim?.shootable) {
    S.lock = { kind: 'body', pid: S.aim.target.pid, zone: S.aim.zone, size: S.aim.size, who: S.aim.person.who };
  } else if (badge && !S.aim?.ally) {
    S.lock = { kind: 'badge', id: badge.id, size: badge.size, pid: byBadge(badge.id)?.pid ?? null };
  } else {
    S.lock = null;
  }

  if (S.firing && WEAPONS[S.weapon].auto) tryFire();

  drawOverlay(v);
  renderLock();
  renderTimer();
  renderReload();
  renderHint();
  renderDead();
  if (S.debug) renderDebug(v);
}

function drawOverlay(v) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = overlay.clientWidth, H = overlay.clientHeight;
  if (overlay.width !== Math.round(W * dpr) || overlay.height !== Math.round(H * dpr)) {
    overlay.width = Math.round(W * dpr);
    overlay.height = Math.round(H * dpr);
  }
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.clearRect(0, 0, W, H);
  const tf = coverTransform(v.width, v.height, W, H);
  if (bodyMode()) drawBodies(tf);
  if (!v.markers.length) return;

  const hitbox = WEAPONS[S.weapon].hitbox;
  for (const m of v.markers) {
    if (m.id === S.badge || m.id < GAME.minBadge || m.id > GAME.maxBadge) continue;
    const p = byBadge(m.id);
    const locked = S.lock?.kind === 'badge' && S.lock.id === m.id;
    const shootable = validBadge(m.id);
    const color = locked ? '#ff3b5c' : isAlly(p) ? '#46f28a' : shootable ? '#3ef0ff' : 'rgba(180,180,180,.7)';
    const pts = m.corners.map(tf);

    // forgiving hit area (dashed)
    const hb = scalePolygon(m.corners, hitbox).map(tf);
    octx.setLineDash([6, 6]);
    octx.lineWidth = 1.5;
    octx.strokeStyle = locked ? 'rgba(255,59,92,.7)' : 'rgba(62,240,255,.35)';
    poly(hb);
    octx.stroke();

    // badge outline
    octx.setLineDash([]);
    octx.lineWidth = locked ? 4 : 2.5;
    octx.strokeStyle = color;
    poly(pts);
    octx.stroke();

    // name + health above the badge
    const top = Math.min(...hb.map((q) => q.y));
    const c = centroid(pts);
    const label = p ? p.name : `#${m.id}`;
    octx.font = '700 14px system-ui, sans-serif';
    octx.textAlign = 'center';
    octx.lineWidth = 3;
    octx.strokeStyle = 'rgba(0,0,0,.8)';
    octx.strokeText(label, c.x, top - 14);
    octx.fillStyle = color;
    octx.fillText(label, c.x, top - 14);
    if (p && phase() !== 'lobby') {
      const bw = 56;
      octx.fillStyle = 'rgba(0,0,0,.6)';
      octx.fillRect(c.x - bw / 2, top - 8, bw, 5);
      octx.fillStyle = hpColor(p.hp);
      octx.fillRect(c.x - bw / 2, top - 8, (bw * p.hp) / GAME.maxHealth, 5);
    }
  }
}

function drawBodies(tf) {
  for (const person of S.people) {
    const z = person.zones;
    const target = person.who.pid ? byPid(person.who.pid) : null;
    const ally = isAlly(target) || !!person.who.ally;
    const aimed = S.aim?.person === person;
    const locked = aimed && S.aim.shootable;
    const shirt = target?.team || person.who.shirt;
    const base = ally ? '#46f28a' : shirt && teams() ? TEAM_COLOR[shirt] : target ? '#3ef0ff' : 'rgba(200,200,200,.75)';

    // skeleton
    octx.setLineDash([]);
    octx.lineWidth = 3;
    octx.strokeStyle = locked ? 'rgba(255,59,92,.9)' : base;
    octx.globalAlpha = 0.7;
    octx.beginPath();
    for (const [a, b] of SKELETON) {
      if (!z.points[a] || !z.points[b]) continue;
      const p = tf(z.points[a]), q = tf(z.points[b]);
      octx.moveTo(p.x, p.y);
      octx.lineTo(q.x, q.y);
    }
    octx.stroke();
    octx.globalAlpha = 1;

    // the zone under the crosshair
    if (aimed) {
      octx.fillStyle = locked ? 'rgba(255,59,92,.28)' : 'rgba(200,200,200,.2)';
      octx.strokeStyle = locked ? '#ff3b5c' : 'rgba(220,220,220,.8)';
      octx.lineWidth = 2.5;
      if (S.aim.zone === 'head' && z.head) {
        const c = tf(z.head.c), e = tf({ x: z.head.c.x + z.head.r, y: z.head.c.y });
        octx.beginPath();
        octx.arc(c.x, c.y, Math.abs(e.x - c.x), 0, Math.PI * 2);
      } else if (S.aim.zone === 'body') {
        poly(scalePolygon(z.torso, 1.1).map(tf));
      } else {
        // the arm/leg segment nearest the crosshair, drawn as a thick bar
        const aim = { x: vision.frameW / 2, y: vision.frameH / 2 };
        const d = (l) => Math.hypot((l.a.x + l.b.x) / 2 - aim.x, (l.a.y + l.b.y) / 2 - aim.y);
        const limb = [...z.limbs].sort((x, y) => d(x) - d(y))[0];
        if (limb) {
          const a = tf(limb.a), b = tf(limb.b), r = Math.abs(tf({ x: limb.a.x + limb.r, y: 0 }).x - tf({ x: limb.a.x, y: 0 }).x);
          octx.save();
          octx.lineCap = 'round';
          octx.lineWidth = r * 2;
          octx.strokeStyle = locked ? 'rgba(255,59,92,.45)' : 'rgba(200,200,200,.3)';
          octx.beginPath(); octx.moveTo(a.x, a.y); octx.lineTo(b.x, b.y); octx.stroke();
          octx.restore();
        }
        octx.beginPath();
      }
      octx.fill();
      octx.stroke();
    }

    // name tag above the head
    const top = tf({ x: (z.bbox.x0 + z.bbox.x1) / 2, y: z.bbox.y0 });
    const sh = person.who.shirt;
    let label = target ? target.name : sh ? `${sh.toUpperCase()} ?` : '?';
    if (ally) label = `${target?.name ?? sh?.toUpperCase() ?? ''} · ALLY`;
    octx.font = '800 15px system-ui, sans-serif';
    octx.textAlign = 'center';
    octx.lineWidth = 3;
    octx.strokeStyle = 'rgba(0,0,0,.85)';
    octx.strokeText(label, top.x, top.y - 16);
    octx.fillStyle = locked ? '#ff3b5c' : base;
    octx.fillText(label, top.x, top.y - 16);
    if (target && !ally && phase() !== 'lobby') {
      const bw = 60;
      octx.fillStyle = 'rgba(0,0,0,.6)';
      octx.fillRect(top.x - bw / 2, top.y - 10, bw, 5);
      octx.fillStyle = hpColor(target.hp);
      octx.fillRect(top.x - bw / 2, top.y - 10, (bw * target.hp) / GAME.maxHealth, 5);
    }
  }
}

function poly(pts) {
  octx.beginPath();
  pts.forEach((p, i) => (i ? octx.lineTo(p.x, p.y) : octx.moveTo(p.x, p.y)));
  octx.closePath();
}

// ---------- rendering ----------

function renderAll() {
  if (!S.room) return;
  const m = me();
  const ph = phase();
  const isHost = S.room.hostPid === S.pid;

  // health
  const hp = m?.hp ?? GAME.maxHealth;
  $('hp-num').textContent = hp;
  $('hp-bar').style.width = `${(hp / GAME.maxHealth) * 100}%`;
  $('hp-bar').style.background = hpColor(hp);
  $('lowhp').classList.toggle('on', ph === 'playing' && !!m?.alive && hp <= 30);
  $('kills').textContent = m?.kills ?? 0;
  $('deaths').textContent = m?.deaths ?? 0;
  const body = bodyMode();
  const tm = teams();
  const teamKills = (t) => S.room.players.filter((p) => p.team === t).reduce((s, p) => s + p.kills, 0);
  $('room-label').innerHTML = tm && ph !== 'lobby'
    ? `<span style="color:${TEAM_COLOR.red}">RED ${teamKills('red')}</span> – <span style="color:${TEAM_COLOR.blue}">${teamKills('blue')} BLUE</span>`
    : `ROOM ${esc(S.room.code)}${tm && m?.team ? ` · <span style="color:${TEAM_COLOR[m.team]}">TEAM ${m.team.toUpperCase()}</span>` : ''}${body ? ' · BODY' : ` · BADGE #${S.badge}`}`;
  if (m?.alive) $('gun').classList.remove('dead');

  // lobby
  $('lobby-panel').classList.toggle('on', ph === 'lobby' && !S.menuOpen && !S.scan);
  $('scan-panel').classList.toggle('on', !!S.scan);
  $('lobby-code').textContent = S.room.code;
  for (const b of document.querySelectorAll('#seg-mode button')) {
    b.classList.toggle('active', b.dataset.mode === S.room.settings.mode);
    b.disabled = !isHost;
  }
  for (const b of document.querySelectorAll('#seg-teams button')) {
    b.classList.toggle('active', (b.dataset.teams === '1') === tm);
    b.disabled = !isHost;
  }
  $('mode-help').textContent = body && tm
    ? 'Red vs Blue: wear a clear RED or BLUE top that matches your team below. Your top tells everyone which team you are. 1 vs 1 needs nothing else; with 2+ on a team, scan each other too so teammates can be told apart (different trousers or sleeves help). Headshots ×2.'
    : body
    ? 'Hit anywhere on the body (headshots ×2). Each player gets scanned by someone else so the game knows their outfit. Badges still work and win over outfits. Coloured tops work best.'
    : 'Hits count on the printed badge. Most reliable.';
  const connected = S.room.players.filter((p) => p.connected);
  // Scans matter only when someone can't be told apart without them:
  // free-for-all with 3+, or a team with 2+ players (shirt colour covers 1).
  const needScan = (p) => !p.scanned && (tm ? connected.filter((q) => q.team === p.team).length > 1 : connected.length > 2);
  const unscanned = body ? connected.filter(needScan).length : 0;
  $('btn-start').classList.toggle('hidden', !isHost);
  $('btn-start').disabled = connected.length < 2;
  $('btn-start').textContent = connected.length < 2 ? 'Need 2+ players'
    : unscanned ? `Start (${unscanned} not scanned)` : 'Start match';
  $('lobby-wait').classList.toggle('hidden', isHost);
  $('lobby-players').innerHTML = S.room.players
    .slice().sort((a, b) => (tm ? (a.team || '').localeCompare(b.team || '') : 0) || a.badge - b.badge)
    .map((p) => {
      const mine = p.pid === S.pid;
      const team = tm && p.team
        ? `<button class="chip" data-action="${mine ? 'team' : ''}" style="background:${TEAM_COLOR[p.team]}" ${mine ? '' : 'disabled'}>${p.team.toUpperCase()}</button>`
        : '';
      const scan = !body ? ''
        : mine ? (p.scanned ? '<span class="tagx ok">✓ scanned</span>'
          : needScan(p) ? '<span class="tagx warn">ask someone to scan you</span>'
          : tm ? '<span class="tagx">wear your team colour</span>' : '')
        : `<button class="chip ghosty" data-action="scan" data-pid="${esc(p.pid)}">${p.scanned ? '✓ Rescan' : 'Scan'}</button>`;
      return `<li class="${mine ? 'me' : ''} ${p.connected ? '' : 'off'}">
        <span class="badge">${p.badge}</span><span class="name">${esc(p.name)}
        <span class="tagx">${p.pid === S.room.hostPid ? 'HOST' : ''}${mine ? ' YOU' : ''}</span></span>${team}${scan}</li>`;
    })
    .join('');

  // end
  $('end-panel').classList.toggle('on', ph === 'ended' && !S.menuOpen);
  if (ph === 'ended') {
    const ranked = S.room.players.slice().sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.badge - b.badge);
    const winner = byPid(S.room.winner);
    if (tm) {
      const wt = S.room.winnerTeam;
      $('end-title').innerHTML = wt
        ? `<span style="color:${TEAM_COLOR[wt]}">TEAM ${wt.toUpperCase()} WINS</span> ${teamKills('red')}–${teamKills('blue')}`
        : `DRAW ${teamKills('red')}–${teamKills('blue')}`;
    } else {
      $('end-title').textContent = winner ? (winner.pid === S.pid ? 'YOU WIN!' : `${winner.name} wins`) : 'Match over';
    }
    $('end-board').innerHTML = ranked.map((p, i) => `<li class="${p.pid === S.pid ? 'me' : ''} ${i === 0 && !tm ? 'win' : ''}">
      <span class="badge" ${tm && p.team ? `style="background:${TEAM_COLOR[p.team]};color:#fff"` : ''}>${i + 1}</span><span class="name">${esc(p.name)}</span>
      <span class="stat">${p.kills} K · ${p.deaths} D</span></li>`).join('');
    $('btn-again').classList.toggle('hidden', !isHost);
    $('end-wait').classList.toggle('hidden', isHost);
  }

  renderWeapons();
}

function renderWeapons() {
  if (!S.ammo) return;
  const box = $('weapons');
  if (!box.children.length) {
    for (const id of WEAPON_ORDER) {
      const b = document.createElement('button');
      b.dataset.w = id;
      b.innerHTML = `<span class="sw" style="background:${GUN_COLOR[id]}"></span>
        <span><div class="n">${WEAPONS[id].name}</div><div class="a"></div></span>`;
      b.onpointerdown = (e) => { e.preventDefault(); switchWeapon(id); };
      box.appendChild(b);
    }
  }
  for (const b of box.children) {
    const id = b.dataset.w;
    const a = S.ammo[id];
    b.classList.toggle('active', id === S.weapon);
    b.querySelector('.a').textContent = `${a.mag} / ${a.reserve}`;
  }
  const gun = $('gun');
  if (gun.dataset.w !== S.weapon) {
    gun.dataset.w = S.weapon;
    gun.innerHTML = GUN_SVG[S.weapon];
  }
  renderAmmo();
}

function renderAmmo() {
  if (!S.ammo) return;
  const w = WEAPONS[S.weapon];
  const a = S.ammo[S.weapon];
  $('weapon-name').textContent = w.name;
  $('mag').textContent = a.mag;
  $('mag').classList.toggle('low', a.mag <= Math.ceil(w.magSize * 0.25));
  $('reserve').textContent = a.reserve;
  const btn = [...$('weapons').children].find((b) => b.dataset.w === S.weapon);
  if (btn) btn.querySelector('.a').textContent = `${a.mag} / ${a.reserve}`;
}

function renderLock() {
  const ch = $('crosshair');
  const label = $('target-label');
  ch.classList.toggle('locked', !!S.lock);
  let text = '';
  let muted = false;
  if (S.lock) {
    const p = S.lock.pid ? byPid(S.lock.pid) : null;
    const zone = S.lock.kind === 'body' && S.lock.zone !== 'body' ? ` · ${S.lock.zone.toUpperCase()}` : '';
    text = p
      ? (phase() === 'lobby' ? `${p.name}${zone} · practice` : `${p.name}${zone} · ${p.hp} HP`)
      : `Badge #${S.lock.id} · practice`;
  } else if (S.aim) {
    // On a body we can't shoot: say why, so a non-hit never feels random.
    muted = true;
    const sh = S.aim.person.who.shirt;
    text = S.aim.ally ? `${S.aim.target?.name ?? `TEAM ${sh?.toUpperCase()}`} · ALLY`
      : !S.aim.target && S.aim.person.who.unscanned?.length ? `${sh ? sh.toUpperCase() : 'UNIDENTIFIED'} · scan ${S.aim.person.who.unscanned.map(nameOf).join(', ')} first`
      : !S.aim.target && sh ? `${sh.toUpperCase()} · which one? scan your opponents`
      : !S.aim.target && teams() ? 'UNIDENTIFIED · wear a clear red or blue top'
      : !S.aim.target ? 'UNIDENTIFIED · scan players or wear badges'
      : `${S.aim.target.name} · down`;
  }
  label.textContent = text;
  label.classList.toggle('on', !!text);
  label.classList.toggle('muted', muted);
}

function renderTimer() {
  const el = $('timer');
  const ph = phase();
  if (ph === 'playing') {
    const left = Math.max(0, S.room.endsAt - net.serverNow());
    const s = Math.ceil(left / 1000);
    el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    el.classList.toggle('urgent', s <= 30);
  } else {
    el.textContent = ph === 'lobby' ? 'LOBBY' : 'MATCH OVER';
    el.classList.remove('urgent');
  }
}

function renderReload() {
  const ring = $('reload-ring');
  if (!reloading()) { ring.classList.remove('on'); return; }
  const left = S.reloadEnd - net.serverNow();
  const t = Math.min(1, Math.max(0, 1 - left / S.reloadDur));
  ring.classList.add('on');
  $('reload-arc').style.strokeDashoffset = String(251.3 * (1 - t));
}

function renderHint() {
  let text = '';
  const m = me();
  const now = performance.now();
  if (S.tempHint && now < S.tempHint.until) text = S.tempHint.text;
  else if (m?.alive && S.ammo && phase() !== 'ended') {
    const a = S.ammo[S.weapon];
    if (reloading()) text = 'RELOADING…';
    else if (a.mag === 0 && a.reserve === 0) text = 'OUT OF AMMO — SWITCH WEAPON';
    else if (a.mag === 0) text = tilt.available ? '⬇ POINT CAMERA AT THE GROUND TO RELOAD' : 'TAP ⟳ TO RELOAD';
  }
  const el = $('hint');
  if (el.textContent !== text) el.textContent = text;
}

function renderDead() {
  const m = me();
  const dead = phase() === 'playing' && m && !m.alive;
  $('dead-panel').classList.toggle('on', !!dead && !S.menuOpen);
  if (dead) {
    $('dead-by').textContent = S.killedBy ? `by ${nameOf(S.killedBy)}` : '';
    $('respawn-count').textContent = Math.max(0, Math.ceil((m.respawnAt - net.serverNow()) / 1000));
  }
}

function renderDebug(v) {
  $('debug').textContent =
    `detect ${vision.fps.toFixed(0)} fps  ${vision.detectMs.toFixed(0)} ms\n` +
    `frame ${v.width}x${v.height}  cam ${video.videoWidth}x${video.videoHeight}` +
    (vision.longRange ? `  crop ${vision.cropSize}` : '') + '\n' +
    `ping ${net.rtt.toFixed(0)} ms\n` +
    `badges [${v.markers.map((m) => m.id).join(', ')}]` +
    (bodyMode() ? `\nbody ${pose.ready ? `${pose.fps.toFixed(0)} fps ${pose.ms.toFixed(0)} ms ${pose.delegate}` : 'loading'}  people ${S.people.length}${pose.rejected ? ` (${pose.rejected} ghost dropped)` : ""}` : '') +
    (S.aim ? `\naim ${S.aim.zone} ${S.aim.person.who.method ?? '–'} ${(S.aim.person.who.score ?? 0).toFixed(2)}/${(S.aim.person.who.margin ?? 0).toFixed(2)}` : '') +
    (S.lock ? `\nlock ${S.lock.kind} ${S.lock.kind === 'badge' ? '#' + S.lock.id : nameOf(S.lock.pid)} size ${S.lock.size.toFixed(3)} ~${(0.107 / S.lock.size).toFixed(1)}m` : '');
}

// ---------- effects ----------

function muzzleFlash() {
  const mz = $('muzzle');
  mz.className = '';
  void mz.offsetWidth; // restart animation
  mz.className = `flash ${S.weapon}`;
  const gun = $('gun');
  gun.classList.add('recoil');
  setTimeout(() => gun.classList.remove('recoil'), 60);
  const ch = $('crosshair');
  ch.classList.add('kick');
  setTimeout(() => ch.classList.remove('kick'), 70);
}

function hitmarker(confirmed) {
  const h = $('hitmarker');
  h.className = '';
  void h.offsetWidth;
  h.className = confirmed ? 'show confirmed' : 'show';
}

function hurt(byPid_, dmg) {
  sfx.hurt();
  flashVignette();
  banner(`HIT BY ${nameOf(byPid_).toUpperCase()}  −${dmg}`, 'hurt', 900);
}

function flashVignette() {
  const v = $('vignette');
  v.classList.add('on');
  setTimeout(() => v.classList.remove('on'), 120);
}

let bannerTimer = 0;
function banner(text, cls = '', ms = 1200) {
  const b = $('banner');
  b.textContent = text;
  b.className = `on ${cls}`;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => { b.className = cls; }, ms);
}

function setTempHint(text, ms) {
  S.tempHint = { text, until: performance.now() + ms };
}

function addFeed(by, target, weapon, zone) {
  const d = document.createElement('div');
  if (by === S.pid || target === S.pid) d.className = 'me';
  d.innerHTML = `<span class="k">${esc(nameOf(by))}</span> ⟶ ${esc(WEAPONS[weapon]?.name ?? '')}${zone === 'head' ? ' 🎯' : ''} ⟶ <span class="v">${esc(nameOf(target))}</span>`;
  const feed = $('feed');
  feed.prepend(d);
  while (feed.children.length > 4) feed.lastChild.remove();
  setTimeout(() => { d.style.opacity = '0'; setTimeout(() => d.remove(), 500); }, 5000);
}

let toastTimer = 0;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2200);
}

function hpColor(hp) {
  return hp > 60 ? '#46f28a' : hp > 30 ? '#ffcc33' : '#ff3b5c';
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- controls ----------

function initControls() {
  const fire = $('btn-fire');
  const press = (e) => {
    e.preventDefault();
    fire.setPointerCapture?.(e.pointerId);
    fire.classList.add('pressed');
    S.firing = true;
    tryFire();
  };
  const release = () => { S.firing = false; fire.classList.remove('pressed'); };
  fire.addEventListener('pointerdown', press);
  fire.addEventListener('pointerup', release);
  fire.addEventListener('pointercancel', release);
  fire.addEventListener('lostpointercapture', release);
  fire.addEventListener('contextmenu', (e) => e.preventDefault());

  $('btn-reload').addEventListener('pointerdown', (e) => { e.preventDefault(); requestReload('button'); });

  // Keyboard for testing on a laptop: Space = fire, R = reload, 1-3 = weapons.
  window.addEventListener('keydown', (e) => {
    if (!S.joined || e.target.tagName === 'INPUT') return;
    if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) { S.firing = true; tryFire(); } }
    else if (e.key === 'r' || e.key === 'R') requestReload('button');
    else if (['1', '2', '3'].includes(e.key)) switchWeapon(WEAPON_ORDER[Number(e.key) - 1]);
  });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') S.firing = false; });

  $('btn-start').onclick = () => net.send({ t: 'start' });
  $('seg-mode').onclick = (e) => {
    const b = e.target.closest('button[data-mode]');
    if (b && !b.disabled) net.send({ t: 'settings', mode: b.dataset.mode });
  };
  $('seg-teams').onclick = (e) => {
    const b = e.target.closest('button[data-teams]');
    if (b && !b.disabled) net.send({ t: 'settings', teams: b.dataset.teams === '1' });
  };
  $('lobby-players').onclick = (e) => {
    const b = e.target.closest('button[data-action]');
    if (!b) return;
    if (b.dataset.action === 'scan') startScan(b.dataset.pid);
    if (b.dataset.action === 'team') net.send({ t: 'team', team: me()?.team === 'red' ? 'blue' : 'red' });
  };
  $('btn-scan-cancel').onclick = () => stopScan();
  $('btn-again').onclick = () => net.send({ t: 'lobby' });
  $('btn-invite').onclick = async () => {
    const url = `${location.origin}/?room=${S.room.code}`;
    try {
      if (navigator.share) await navigator.share({ title: 'Isang Bala Ka Lang', text: `Join room ${S.room.code}`, url });
      else { await navigator.clipboard.writeText(url); toast('Invite link copied'); }
    } catch { /* share cancelled */ }
  };

  const setMenu = (open) => {
    S.menuOpen = open;
    $('menu-panel').classList.toggle('on', open);
    S.firing = false;
    renderAll();
  };
  $('btn-menu').onclick = () => setMenu(!S.menuOpen);
  $('btn-menu-close').onclick = () => setMenu(false);
  $('btn-leave').onclick = () => { net.close(); location.href = `/?room=${S.room?.code ?? ''}`; };
  $('opt-longrange').checked = store.get('longrange') === '1';
  vision.setLongRange($('opt-longrange').checked);
  $('opt-longrange').onchange = (e) => { vision.setLongRange(e.target.checked); store.set('longrange', e.target.checked ? '1' : '0'); };
  $('opt-debug').onchange = (e) => { S.debug = e.target.checked; $('debug').classList.toggle('on', S.debug); };
  $('opt-lefty').onchange = (e) => { document.body.classList.toggle('lefty', e.target.checked); store.set('lefty', e.target.checked ? '1' : '0'); };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && S.joined) keepAwake();
    if (document.visibilityState === 'hidden') S.firing = false;
  });
}

// Keep the screen on during a match.
let wakeLock = null;
async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
}

initJoin();
initControls();
requestAnimationFrame(frame);

// Summarise a playtest log.
//   npm run report                 → latest log file
//   npm run report -- logs/x.jsonl → a specific file
//   npm run report -- --room ABCD  → only one room
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { estimateMetres } from '../public/js/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const roomFilter = args.includes('--room') ? args[args.indexOf('--room') + 1]?.toUpperCase() : null;
let file = args.find((a) => a.endsWith('.jsonl'));
if (!file) {
  const dir = path.join(ROOT, 'logs');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort() : [];
  if (!files.length) { console.log('No playtest logs yet. Play a match first (logs/ folder).'); process.exit(0); }
  file = path.join(dir, files.at(-1));
}

const events = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return null; } })
  .filter((e) => e && (!roomFilter || e.room === roomFilter));

const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–');
const avg = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);
const fmt = (x, d = 0) => (Number.isFinite(x) ? x.toFixed(d) : '–');
const time = (ts) => new Date(ts).toLocaleTimeString();
const pad = (s, n) => String(s).padEnd(n);

function phoneName(ua = '') {
  const a = ua.match(/Android [\d.]+; ([^;)]+)/);
  if (a) return a[1].replace(/ Build.*/, '').trim();
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Windows|Macintosh|Linux/.test(ua)) return 'Computer';
  return 'Unknown';
}

// ---------- players ----------
const players = new Map();
const P = (pid) => {
  if (!players.has(pid)) {
    players.set(pid, {
      pid, name: pid.slice(0, 6), badge: '?', fires: [], reloads: { tilt: 0, button: 0, unknown: 0 },
      diags: [], device: null,
    });
  }
  return players.get(pid);
};
for (const e of events) {
  if (!e.pid) continue;
  const p = P(e.pid);
  if (e.type === 'join') { p.name = e.name; p.badge = e.badge; if (e.device) p.device = e.device; }
  if (e.type === 'fire') p.fires.push(e);
  if (e.type === 'reload') p.reloads[e.source] = (p.reloads[e.source] || 0) + 1;
  if (e.type === 'diag' && e.diag) p.diags.push(e.diag);
}

console.log(`\nPlaytest report · ${path.basename(file)}${roomFilter ? ` · room ${roomFilter}` : ''}`);
console.log('='.repeat(64));

// ---------- matches ----------
const starts = events.filter((e) => e.type === 'start');
const ends = events.filter((e) => e.type === 'end');
console.log(`\nMATCHES (${starts.length} started, ${ends.length} finished)`);
for (const s of starts) {
  const end = ends.find((e) => e.room === s.room && e.ts > s.ts);
  const mins = end ? ((end.ts - s.ts) / 60000).toFixed(1) : '?';
  console.log(`  ${time(s.ts)} room ${s.room} · ${s.players.length} players · ${mins} min · ${end ? `ended by ${end.reason}` : 'not finished'}`);
  if (end) console.log('    ' + end.board.map((b, i) => `${i + 1}. ${b.name} ${b.kills}K/${b.deaths}D`).join('   '));
}

// ---------- shooting ----------
console.log('\nSHOOTING (match time only, practice excluded)');
console.log(`  ${pad('Player', 14)}${pad('Shots', 7)}${pad('Locked', 8)}${pad('Hits', 6)}${pad('Kills', 7)}${pad('Near-miss', 11)}${pad('No badge', 10)}Rejected`);
const allHitSizes = [];
const issues = [];
let totalShots = 0, totalNear = 0, totalBlind = 0;
for (const p of players.values()) {
  const shots = p.fires.filter((f) => f.phase === 'playing' && !String(f.result).startsWith('rejected'));
  if (!shots.length && !p.fires.length) continue;
  const locked = shots.filter((f) => f.diag?.locked || f.target != null);
  const hits = shots.filter((f) => f.result === 'hit' || f.result === 'kill');
  const kills = shots.filter((f) => f.result === 'kill');
  const missed = shots.filter((f) => f.target == null);
  const near = missed.filter((f) => f.diag?.near != null && f.diag.near <= 1.5);
  const blind = missed.filter((f) => f.diag && f.diag.seen === 0);
  const rejected = p.fires.filter((f) => String(f.result).startsWith('rejected'));
  const rej = {};
  for (const r of rejected) rej[r.result.split(':')[1]] = (rej[r.result.split(':')[1]] || 0) + 1;
  hits.forEach((h) => allHitSizes.push({ size: h.size, weapon: h.weapon, dmg: h.dmg }));
  totalShots += shots.length; totalNear += near.length; totalBlind += blind.length;
  console.log(`  ${pad(`${p.name} #${p.badge}`, 14)}${pad(shots.length, 7)}${pad(pct(locked.length, shots.length), 8)}${pad(hits.length, 6)}${pad(kills.length, 7)}${pad(near.length, 11)}${pad(blind.length, 10)}${Object.entries(rej).map(([k, v]) => `${k}:${v}`).join(' ') || '–'}`);
}
console.log('  Near-miss = crosshair just outside a visible badge\'s hit area.');
console.log('  No badge  = fired while the camera saw no opponent badge at all.');

// ---------- distances ----------
console.log('\nHIT DISTANCES (estimated from badge size; assumes large badges)');
if (!allHitSizes.length) console.log('  No hits recorded.');
else {
  const buckets = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 99]];
  for (const [lo, hi] of buckets) {
    const n = allHitSizes.filter((h) => { const d = estimateMetres(h.size); return d >= lo && d < hi; }).length;
    console.log(`  ${pad(hi === 99 ? `${lo}+ m` : `${lo}–${hi} m`, 8)} ${'█'.repeat(Math.round((40 * n) / allHitSizes.length))} ${n}`);
  }
  const far = Math.max(...allHitSizes.map((h) => estimateMetres(h.size)));
  console.log(`  Longest hit: ~${fmt(far, 1)} m`);
  for (const w of ['pistol', 'rifle', 'shotgun']) {
    const hs = allHitSizes.filter((h) => h.weapon === w);
    if (hs.length) console.log(`  ${pad(w, 8)} ${hs.length} hits · avg ${fmt(avg(hs.map((h) => estimateMetres(h.size))), 1)} m · avg dmg ${fmt(avg(hs.map((h) => h.dmg)), 0)}`);
  }
}

// ---------- body mode ----------
const bodyShots = [...players.values()].flatMap((p) => p.fires)
  .filter((f) => f.phase === 'playing' && !String(f.result).startsWith('rejected') && (f.diag?.bodyAim || f.method === 'outfit' || f.method === 'solo' || f.method === 'team'));
if (bodyShots.length) {
  console.log('\nBODY MODE');
  const count = (xs, key) => xs.reduce((m, x) => { const k = key(x) ?? '–'; m[k] = (m[k] || 0) + 1; return m; }, {});
  const show = (o) => Object.entries(o).map(([k, v]) => `${k}: ${v}`).join('   ') || '–';
  const onBody = bodyShots.filter((f) => f.diag?.bodyAim);
  const unid = onBody.filter((f) => f.diag?.unidentified);
  const friendly = bodyShots.filter((f) => f.result === 'friendly' || f.diag?.friendly);
  const hits = bodyShots.filter((f) => f.result === 'hit' || f.result === 'kill');
  console.log(`  Shots with crosshair on a body: ${onBody.length}   identified: ${pct(onBody.length - unid.length, onBody.length)}   unidentified: ${unid.length}   on a teammate: ${friendly.length}`);
  console.log(`  Hits by how the player was recognised → ${show(count(hits, (f) => f.method))}`);
  console.log(`  Hits by body part                     → ${show(count(hits, (f) => f.zone))}`);
  const outfit = hits.filter((f) => f.method === 'outfit');
  if (outfit.length) console.log(`  Outfit matches: avg similarity ${fmt(avg(outfit.map((f) => f.diag?.score ?? NaN).filter(Number.isFinite)), 2)}, avg margin over next player ${fmt(avg(outfit.map((f) => f.diag?.margin ?? NaN).filter(Number.isFinite)), 2)}`);
  if (unid.length) console.log(`  Unidentified shots: avg best similarity ${fmt(avg(unid.map((f) => f.diag?.score ?? NaN).filter(Number.isFinite)), 2)}, avg margin ${fmt(avg(unid.map((f) => f.diag?.margin ?? NaN).filter(Number.isFinite)), 2)}  (thresholds: similarity ≥ 0.7 and margin ≥ 0.1)`);
  const scans = events.filter((e) => e.type === 'scan');
  if (scans.length) console.log(`  Outfit scans: ${scans.length} (${[...new Set(scans.map((s) => P(s.target).name))].join(', ')})`);
  for (const p of players.values()) {
    const pf = avg(p.diags.map((d) => d.poseFps).filter((x) => x > 0));
    if (pf > 0) console.log(`  ${pad(`${p.name} #${p.badge}`, 14)} body scans ${fmt(pf)} fps · ${fmt(avg(p.diags.map((d) => d.poseMs).filter((x) => x > 0)))} ms`);
    if (pf > 0 && pf < 8) issues.push(`${p.name}'s phone runs body detection at only ~${fmt(pf)} fps: Body mode will feel laggy on it.`);
  }
  if (onBody.length >= 15 && unid.length / onBody.length > 0.2) {
    issues.push(`${pct(unid.length, onBody.length)} of body shots were unidentified: rescan players where you play, ask for distinct coloured tops, or add badges. If the margins above sit just under 0.1, BODY.matchMargin in config.js can be lowered a little.`);
  }
}

// ---------- reload ----------
console.log('\nRELOADS');
for (const p of players.values()) {
  const r = p.reloads;
  if (r.tilt + r.button + r.unknown === 0) continue;
  console.log(`  ${pad(`${p.name} #${p.badge}`, 14)} point-down: ${r.tilt}   button: ${r.button}`);
  if (r.button > 2 && r.tilt === 0) issues.push(`${p.name} never reloaded by pointing down: motion sensor blocked/denied, or they didn't know about it.`);
}

// ---------- devices ----------
console.log('\nPHONES');
console.log(`  ${pad('Player', 14)}${pad('Phone', 18)}${pad('Camera', 11)}${pad('Scan fps', 10)}${pad('Scan ms', 9)}${pad('Ping', 7)}Range`);
for (const p of players.values()) {
  const ds = p.diags.length ? p.diags : p.device ? [p.device] : [];
  if (!ds.length) continue;
  const last = ds.at(-1);
  const fps = avg(ds.map((d) => d.fps).filter((x) => x > 0));
  const ms = avg(ds.map((d) => d.detectMs).filter((x) => x > 0));
  const rtt = avg(ds.map((d) => d.rtt).filter((x) => x > 0));
  console.log(`  ${pad(`${p.name} #${p.badge}`, 14)}${pad(phoneName(p.device?.ua || last.ua).slice(0, 17), 18)}${pad(`${last.camW}x${last.camH}`, 11)}${pad(fmt(fps), 10)}${pad(fmt(ms), 9)}${pad(fmt(rtt), 7)}${last.longRange ? 'long' : 'normal'}`);
  if (fps > 0 && fps < 12) issues.push(`${p.name}'s phone scans only ~${fmt(fps)} fps: lock-on will feel laggy. Try turning Long-range off.`);
  if (rtt > 150) issues.push(`${p.name} had ~${fmt(rtt)} ms ping: weak Wi-Fi where they played.`);
}

// ---------- reading the numbers ----------
if (totalShots >= 20) {
  if (totalNear / totalShots > 0.25) issues.push(`${pct(totalNear, totalShots)} of shots were near misses: the hit areas may be too strict (raise "hitbox" in config.js).`);
  if (totalBlind / totalShots > 0.4) issues.push(`${pct(totalBlind, totalShots)} of shots fired with no badge in view: either spray-and-pray, or badges not being detected (distance, glare, angle). Compare with what players said.`);
}
console.log('\nWHAT THE NUMBERS SUGGEST');
if (!issues.length) console.log('  Nothing stands out. Compare with what players felt.');
for (const i of issues) console.log(`  • ${i}`);
console.log('');

// Server game rules: ammo, fire rate, reload, damage, kills, respawn, match end.
import assert from 'node:assert/strict';
import { Room } from '../server/game.js';
import { GAME, WEAPONS, BODY, damageFor, BADGE_SIZE_AT_1M } from '../public/js/config.js';

let clock = 1_000_000;
const now = () => clock;
const advance = (ms) => { clock += ms; };

function setup() {
  const sent = [];
  const room = new Room('TEST', {
    now,
    send: (pid, msg) => sent.push({ to: pid, ...msg }),
    broadcast: (msg) => sent.push({ to: '*', ...msg }),
  });
  room.join({ pid: 'alice-0001', name: 'Alice', badge: 1 });
  room.join({ pid: 'bobby-0002', name: 'Bob', badge: 2 });
  return { room, sent, a: room.players.get('alice-0001'), b: room.players.get('bobby-0002') };
}

function startPastProtection(room) {
  room.start('alice-0001');
  advance(GAME.spawnProtectionMs + 1);
}

let passed = 0;
function test(name, fn) { fn(); passed++; console.log(`  ok  ${name}`); }

console.log('game rules');

test('first player is host; only host can start', () => {
  const { room, sent } = setup();
  assert.equal(room.hostPid, 'alice-0001');
  room.start('bobby-0002');
  assert.equal(room.phase, 'lobby');
  assert.ok(sent.some((m) => m.t === 'error' && m.to === 'bobby-0002'));
  room.start('alice-0001');
  assert.equal(room.phase, 'playing');
});

test('duplicate badge is rejected with a free suggestion', () => {
  const { room } = setup();
  const res = room.join({ pid: 'carol-0003', name: 'Carol', badge: 2 });
  assert.match(res.error, /taken.*#3/);
  assert.equal(room.join({ pid: 'carol-0003', name: 'Carol' }).player.badge, 3);
});

test('a hit deducts damage based on weapon and distance', () => {
  const { room, b } = setup();
  startPastProtection(room);
  room.fire('alice-0001', { weapon: 'pistol', hit: { badge: 2, size: 0.2 } });
  assert.equal(b.hp, GAME.maxHealth - WEAPONS.pistol.damage);
  advance(1000);
  room.fire('alice-0001', { weapon: 'pistol', hit: { badge: 2, size: 0.01 } });
  assert.equal(b.hp, GAME.maxHealth - WEAPONS.pistol.damage - damageFor('pistol', 0.01));
});

test('each shot uses one round; empty magazine cannot fire', () => {
  const { room, a, b } = setup();
  startPastProtection(room);
  for (let i = 0; i < WEAPONS.pistol.magSize + 3; i++) {
    room.fire('alice-0001', { weapon: 'pistol', hit: null });
    advance(WEAPONS.pistol.fireDelayMs);
  }
  assert.equal(a.ammo.pistol.mag, 0);
  room.fire('alice-0001', { weapon: 'pistol', hit: { badge: 2, size: 0.2 } });
  assert.equal(b.hp, GAME.maxHealth);
});

test('firing faster than the weapon allows is ignored', () => {
  const { room, a } = setup();
  startPastProtection(room);
  room.fire('alice-0001', { weapon: 'pistol' });
  room.fire('alice-0001', { weapon: 'pistol' });
  room.fire('alice-0001', { weapon: 'pistol' });
  assert.equal(a.ammo.pistol.mag, WEAPONS.pistol.magSize - 1);
});

test('reload takes time and moves rounds from reserve', () => {
  const { room, a } = setup();
  startPastProtection(room);
  for (let i = 0; i < 5; i++) { room.fire('alice-0001', { weapon: 'pistol' }); advance(400); }
  room.reload('alice-0001');
  room.fire('alice-0001', { weapon: 'pistol' }); // can't fire while reloading
  assert.equal(a.ammo.pistol.mag, WEAPONS.pistol.magSize - 5);
  advance(WEAPONS.pistol.reloadMs);
  room.tick();
  assert.equal(a.ammo.pistol.mag, WEAPONS.pistol.magSize);
  assert.equal(a.ammo.pistol.reserve, WEAPONS.pistol.reserve - 5);
});

test('switching weapon cancels reload and keeps separate ammo', () => {
  const { room, a } = setup();
  startPastProtection(room);
  room.fire('alice-0001', { weapon: 'pistol' });
  room.reload('alice-0001');
  room.switchWeapon('alice-0001', 'rifle');
  assert.equal(a.reloadingUntil, 0);
  assert.equal(a.ammo.rifle.mag, WEAPONS.rifle.magSize);
  room.fire('alice-0001', { weapon: 'pistol' }); // wrong weapon → ignored
  assert.equal(a.ammo.pistol.mag, WEAPONS.pistol.magSize - 1);
});

test('cannot shoot yourself; spawn protection blocks damage', () => {
  const { room, a, b, sent } = setup();
  room.start('alice-0001');
  room.fire('alice-0001', { weapon: 'pistol', hit: { badge: 1, size: 0.2 } });
  assert.equal(a.hp, GAME.maxHealth);
  advance(400);
  room.fire('alice-0001', { weapon: 'pistol', hit: { badge: 2, size: 0.2 } });
  assert.equal(b.hp, GAME.maxHealth);
  assert.ok(sent.some((m) => m.kind === 'shielded'));
});

test('no damage in the lobby (practice shooting only)', () => {
  const { room, b } = setup();
  room.fire('alice-0001', { weapon: 'pistol', hit: { badge: 2, size: 0.2 } });
  assert.equal(b.hp, GAME.maxHealth);
});

test('kill, kill feed, and respawn with full health and ammo', () => {
  const { room, a, b, sent } = setup();
  startPastProtection(room);
  room.switchWeapon('alice-0001', 'shotgun');
  room.fire('alice-0001', { weapon: 'shotgun', hit: { badge: 2, size: 0.3 } });
  advance(1000);
  room.fire('alice-0001', { weapon: 'shotgun', hit: { badge: 2, size: 0.3 } });
  assert.equal(b.alive, false);
  assert.equal(a.kills, 1);
  assert.equal(b.deaths, 1);
  assert.ok(sent.some((m) => m.kind === 'kill' && m.by === 'alice-0001' && m.target === 'bobby-0002'));
  // dead players can't shoot
  room.fire('bobby-0002', { weapon: 'pistol', hit: { badge: 1, size: 0.3 } });
  assert.equal(a.hp, GAME.maxHealth);
  advance(GAME.respawnSeconds * 1000);
  room.tick();
  assert.equal(b.alive, true);
  assert.equal(b.hp, GAME.maxHealth);
});

test('match ends on time and on kill limit', () => {
  const { room } = setup();
  room.start('alice-0001');
  advance(GAME.matchSeconds * 1000);
  room.tick();
  assert.equal(room.phase, 'ended');

  const s = setup();
  startPastProtection(s.room);
  s.a.kills = GAME.killLimit - 1;
  s.b.hp = 1;
  s.room.fire('alice-0001', { weapon: 'pistol', hit: { badge: 2, size: 0.2 } });
  assert.equal(s.room.phase, 'ended');
  assert.equal(s.room.winnerPid, 'alice-0001');
});

test('reconnect keeps stats; disconnect in lobby frees the badge', () => {
  const { room, a } = setup();
  startPastProtection(room);
  a.kills = 3;
  room.disconnect('alice-0001');
  assert.equal(room.hostPid, 'bobby-0002');
  const res = room.join({ pid: 'alice-0001', name: 'Alice' });
  assert.equal(res.reconnected, true);
  assert.equal(res.player.kills, 3);

  const l = setup();
  l.room.disconnect('bobby-0002');
  assert.equal(l.room.join({ pid: 'carol-0003', name: 'Carol', badge: 2 }).player.badge, 2);
});

test('every shot is logged with its outcome', () => {
  const logs = [];
  const room = new Room('LOGS', { now, log: (e) => logs.push(e) });
  room.join({ pid: 'alice-0001', name: 'Alice', badge: 1 });
  room.join({ pid: 'bobby-0002', name: 'Bob', badge: 2 });
  room.fire('alice-0001', { weapon: 'pistol', hit: { badge: 2, size: 0.05 } });
  room.start('alice-0001');
  advance(GAME.spawnProtectionMs + 1);
  room.fire('alice-0001', { weapon: 'pistol', hit: null, diag: { near: 1.2 } });
  room.fire('alice-0001', { weapon: 'pistol', hit: null });
  advance(400);
  room.fire('alice-0001', { weapon: 'pistol', hit: { badge: 2, size: 0.05 } });
  room.reload('alice-0001', 'tilt');
  const fires = logs.filter((e) => e.type === 'fire').map((e) => e.result);
  assert.deepEqual(fires, ['practice', 'miss', 'rejected:rate', 'hit']);
  assert.equal(logs.find((e) => e.type === 'fire' && e.result === 'miss').diag.near, 1.2);
  assert.equal(logs.find((e) => e.type === 'reload').source, 'tilt');
  assert.ok(logs.every((e) => e.room === 'LOGS'));
  assert.equal(logs.filter((e) => e.type === 'join').length, 2);
});

test('damage curve: pistol full to 2 m, shotgun only strong up close', () => {
  const at = (w, metres) => damageFor(w, BADGE_SIZE_AT_1M / metres);
  assert.equal(at('pistol', 2), WEAPONS.pistol.damage);
  assert.ok(at('pistol', 4) < WEAPONS.pistol.damage);
  assert.equal(at('shotgun', 1.5), WEAPONS.shotgun.damage);
  assert.ok(at('shotgun', 3) < at('pistol', 3));
  assert.ok(at('rifle', 5) > 0.7 * WEAPONS.rifle.damage);
});

console.log('body mode & teams');

const SIG = { upper: [0.5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

function bodyRoom() {
  const s = setup();
  s.room.setSettings('alice-0001', { mode: 'body' });
  return s;
}

test('only the host changes settings, and not mid-match', () => {
  const { room } = setup();
  room.setSettings('bobby-0002', { mode: 'body' });
  assert.equal(room.settings.mode, 'badge');
  room.setSettings('alice-0001', { mode: 'body' });
  assert.equal(room.settings.mode, 'body');
  room.start('alice-0001');
  room.setSettings('alice-0001', { mode: 'badge' });
  assert.equal(room.settings.mode, 'body');
});

test('body hit by player id; headshot doubles, limb reduces damage', () => {
  const { room, b } = bodyRoom();
  startPastProtection(room);
  const base = damageFor('pistol', 0.2);
  room.fire('alice-0001', { weapon: 'pistol', hit: { pid: 'bobby-0002', zone: 'head', size: 0.2, method: 'outfit' } });
  assert.equal(b.hp, GAME.maxHealth - base * BODY.zoneDamage.head);
  advance(400);
  const hp = b.hp;
  room.fire('alice-0001', { weapon: 'pistol', hit: { pid: 'bobby-0002', zone: 'limb', size: 0.2, method: 'outfit' } });
  assert.equal(b.hp, hp - Math.round(base * BODY.zoneDamage.limb));
});

test('zones are ignored in badge mode (no fake headshots)', () => {
  const { room, b } = setup();
  startPastProtection(room);
  room.fire('alice-0001', { weapon: 'pistol', hit: { badge: 2, zone: 'head', size: 0.2 } });
  assert.equal(b.hp, GAME.maxHealth - damageFor('pistol', 0.2));
});

test('teams: balanced on enable, no friendly fire, team kill limit', () => {
  const { room, a, b } = setup();
  room.join({ pid: 'carol-0003', name: 'Carol', badge: 3 });
  room.join({ pid: 'dave-00004', name: 'Dave', badge: 4 });
  room.setSettings('alice-0001', { teams: true });
  const teams = [...room.players.values()].map((p) => p.team);
  assert.deepEqual(teams.sort(), ['blue', 'blue', 'red', 'red']);
  const mate = [...room.players.values()].find((p) => p.pid !== a.pid && p.team === a.team);
  const foe = [...room.players.values()].find((p) => p.team !== a.team);
  startPastProtection(room);
  room.fire('alice-0001', { weapon: 'pistol', hit: { badge: mate.badge, size: 0.2 } });
  assert.equal(mate.hp, GAME.maxHealth);
  advance(400);
  room.fire('alice-0001', { weapon: 'pistol', hit: { badge: foe.badge, size: 0.2 } });
  assert.ok(foe.hp < GAME.maxHealth);
  a.kills = GAME.teamKillLimit - 1;
  foe.hp = 1;
  advance(400);
  room.fire('alice-0001', { weapon: 'pistol', hit: { badge: foe.badge, size: 0.2 } });
  assert.equal(room.phase, 'ended');
  assert.equal(room.winnerTeam, a.team);
  void b;
});

test('red vs blue in body mode: a hit found by shirt colour is logged as "team"', () => {
  const logs = [];
  const room = new Room('SHIRT', { now, log: (e) => logs.push(e) });
  room.join({ pid: 'alice-0001', name: 'Alice', badge: 1 });
  room.join({ pid: 'bobby-0002', name: 'Bob', badge: 2 });
  room.setSettings('alice-0001', { mode: 'body', teams: true });
  const bob = room.players.get('bobby-0002');
  assert.notEqual(bob.team, room.players.get('alice-0001').team);
  startPastProtection(room);
  room.fire('alice-0001', { weapon: 'pistol', hit: { pid: bob.pid, zone: 'body', size: 0.2, method: 'team' } });
  assert.ok(bob.hp < GAME.maxHealth);
  assert.equal(logs.find((e) => e.type === 'fire').method, 'team');
});

test('outfit scans: stored for the target, self-scan and junk rejected', () => {
  const { room, b, sent } = bodyRoom();
  room.setSignature('alice-0001', 'bobby-0002', SIG);
  assert.deepEqual(b.signature.upper, SIG.upper);
  assert.equal(room.publicState().players.find((p) => p.pid === b.pid).scanned, true);
  room.setSignature('alice-0001', 'alice-0001', SIG);
  assert.equal(room.players.get('alice-0001').signature, null);
  room.setSignature('alice-0001', 'bobby-0002', { upper: [1, 2, 3] });
  assert.deepEqual(b.signature.upper, SIG.upper);
  assert.ok(sent.filter((m) => m.t === 'error').length >= 2);
});

console.log(`\n${passed} game tests passed\n`);

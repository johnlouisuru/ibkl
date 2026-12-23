// Authoritative game rules for one room. No networking in here: the room
// talks to the outside world through `send(pid, msg)` and `broadcast(msg)`,
// and reads time through `now()`, so it can be unit tested deterministically.

import { GAME, WEAPONS, WEAPON_ORDER, BODY, ZONES, damageFor } from '../public/js/config.js';
import { BINS, REGIONS } from '../public/js/body.js';

export const MODES = ['badge', 'body'];
export const TEAMS = ['red', 'blue'];

const FIRE_RATE_TOLERANCE = 0.75; // allow some network jitter on fire timing
const MAX_NAME = 16;

export class Room {
  constructor(code, { now = Date.now, send = () => {}, broadcast = () => {}, log = () => {} } = {}) {
    this.code = code;
    this.now = now;
    this.send = send;
    this.broadcast = broadcast;
    this.log = (ev) => log({ room: this.code, ...ev });
    this.players = new Map(); // pid -> player
    this.hostPid = null;
    this.phase = 'lobby';     // lobby | playing | ended
    this.endsAt = 0;
    this.winnerPid = null;
    this.winnerTeam = null;
    this.emptySince = null;
    // mode: 'badge' = hits only on printed badges
    //       'body'  = hits anywhere on a person (badge, outfit scan, or sole opponent identifies them)
    this.settings = { mode: 'badge', teams: false };
  }

  // ---------- membership ----------

  join({ pid, name, badge, device }) {
    const res = this.joinInner({ pid, name, badge });
    if (res.player) {
      this.log({ type: 'join', pid, name: res.player.name, badge: res.player.badge, reconnected: !!res.reconnected, device });
    }
    return res;
  }

  joinInner({ pid, name, badge }) {
    if (typeof pid !== 'string' || pid.length < 8 || pid.length > 64) {
      return { error: 'Invalid player id.' };
    }
    name = String(name || '').trim().slice(0, MAX_NAME) || 'Player';

    const existing = this.players.get(pid);
    if (existing) {
      // Reconnect: keep stats, health and ammo.
      existing.connected = true;
      existing.name = name;
      this.emptySince = null;
      if (!this.hostPid || !this.players.get(this.hostPid)?.connected) this.hostPid = pid;
      this.pushState();
      return { player: existing, reconnected: true };
    }

    const connected = [...this.players.values()].filter((p) => p.connected);
    if (connected.length >= GAME.maxPlayersPerRoom) return { error: 'Room is full.' };

    const taken = new Set(connected.map((p) => p.badge));
    badge = Number(badge);
    if (!Number.isInteger(badge) || badge < GAME.minBadge || badge > GAME.maxBadge) {
      badge = this.freeBadge(taken);
      if (!badge) return { error: 'No free badges left.' };
    } else if (taken.has(badge)) {
      const free = this.freeBadge(taken);
      return { error: `Badge #${badge} is already taken.${free ? ` Badge #${free} is free.` : ''}` };
    }

    // Drop a disconnected ghost that was holding this badge.
    for (const [opid, p] of this.players) {
      if (!p.connected && p.badge === badge) this.players.delete(opid);
    }

    const player = {
      pid, name, badge,
      connected: true,
      hp: GAME.maxHealth,
      alive: true,
      kills: 0,
      deaths: 0,
      respawnAt: 0,
      protectedUntil: 0,
      weapon: 'pistol',
      ammo: freshAmmo(),
      reloadingUntil: 0,
      lastFireAt: 0,
      lastHitBy: null,
      team: this.settings.teams ? this.smallerTeam() : null,
      signature: null,   // outfit colours, set by another player's scan
      scannedBy: null,
    };
    this.players.set(pid, player);
    this.emptySince = null;
    if (!this.hostPid || !this.players.get(this.hostPid)?.connected) this.hostPid = pid;
    this.pushState();
    return { player };
  }

  smallerTeam() {
    const n = { red: 0, blue: 0 };
    for (const p of this.players.values()) if (p.connected && p.team) n[p.team]++;
    return n.red <= n.blue ? 'red' : 'blue';
  }

  // ---------- lobby settings ----------

  setSettings(pid, { mode, teams } = {}) {
    if (pid !== this.hostPid) return this.reject(pid, 'Only the host can change settings.');
    if (this.phase === 'playing') return this.reject(pid, 'Settings can only change between matches.');
    if (MODES.includes(mode)) this.settings.mode = mode;
    if (typeof teams === 'boolean' && teams !== this.settings.teams) {
      this.settings.teams = teams;
      for (const p of this.players.values()) p.team = null;
      if (teams) {
        const ordered = [...this.players.values()].filter((p) => p.connected).sort((a, b) => a.badge - b.badge);
        ordered.forEach((p, i) => { p.team = TEAMS[i % 2]; });
      }
    }
    this.log({ type: 'settings', ...this.settings });
    this.pushState();
  }

  setTeam(pid, team) {
    const p = this.players.get(pid);
    if (!p || !this.settings.teams || !TEAMS.includes(team) || this.phase === 'playing') return;
    p.team = team;
    this.pushState();
  }

  // Player `byPid` scanned player `targetPid`'s outfit.
  setSignature(byPid, targetPid, sig) {
    const target = this.players.get(String(targetPid));
    if (!target || !this.players.has(byPid)) return;
    if (this.phase === 'playing') return this.reject(byPid, 'Scan players in the lobby, between matches.');
    if (byPid === target.pid) return this.reject(byPid, "You can't scan yourself: ask another player to scan you.");
    const clean = cleanSignature(sig);
    if (!clean) return this.reject(byPid, 'Scan failed: keep the whole body in view and try again.');
    target.signature = clean;
    target.scannedBy = byPid;
    this.log({ type: 'scan', by: byPid, target: target.pid, signature: clean });
    this.pushState();
  }

  freeBadge(taken) {
    for (let b = GAME.minBadge; b <= GAME.maxBadge; b++) if (!taken.has(b)) return b;
    return null;
  }

  disconnect(pid) {
    const p = this.players.get(pid);
    if (!p) return;
    this.log({ type: 'leave', pid, phase: this.phase });
    if (this.phase === 'lobby') this.players.delete(pid);
    else p.connected = false;

    if (this.hostPid === pid) {
      const next = [...this.players.values()].find((x) => x.connected);
      this.hostPid = next ? next.pid : null;
    }
    if (![...this.players.values()].some((x) => x.connected)) this.emptySince = this.now();
    this.pushState();
  }

  isEmpty() {
    return ![...this.players.values()].some((p) => p.connected);
  }

  // ---------- match flow ----------

  start(pid) {
    if (pid !== this.hostPid) return this.reject(pid, 'Only the host can start the match.');
    if (this.phase === 'playing') return;
    const t = this.now();
    // Remove players who left before the restart.
    for (const [opid, p] of this.players) if (!p.connected) this.players.delete(opid);
    for (const p of this.players.values()) {
      Object.assign(p, {
        hp: GAME.maxHealth, alive: true, kills: 0, deaths: 0, respawnAt: 0,
        protectedUntil: t + GAME.spawnProtectionMs, ammo: freshAmmo(),
        reloadingUntil: 0, lastFireAt: 0, lastHitBy: null,
      });
    }
    this.phase = 'playing';
    this.endsAt = t + GAME.matchSeconds * 1000;
    this.winnerPid = null;
    this.winnerTeam = null;
    this.log({
      type: 'start', settings: { ...this.settings },
      players: [...this.players.values()].map((p) => ({ pid: p.pid, name: p.name, badge: p.badge, team: p.team, scanned: !!p.signature })),
    });
    this.broadcast({ t: 'event', kind: 'start' });
    this.pushState();
    for (const p of this.players.values()) this.pushPrivate(p);
  }

  backToLobby(pid) {
    if (pid !== this.hostPid) return this.reject(pid, 'Only the host can do that.');
    if (this.phase !== 'ended') return;
    this.phase = 'lobby';
    for (const [opid, p] of this.players) if (!p.connected) this.players.delete(opid);
    this.pushState();
  }

  end(reason) {
    if (this.phase !== 'playing') return;
    this.phase = 'ended';
    const ranked = this.ranked();
    this.winnerPid = ranked[0]?.pid ?? null;
    if (this.settings.teams) {
      const r = this.teamKills('red'), b = this.teamKills('blue');
      this.winnerTeam = r === b ? null : r > b ? 'red' : 'blue';
    }
    this.log({
      type: 'end', reason, winnerTeam: this.winnerTeam,
      board: ranked.map((p) => ({ pid: p.pid, name: p.name, badge: p.badge, team: p.team, kills: p.kills, deaths: p.deaths })),
    });
    this.broadcast({ t: 'event', kind: 'end', reason, winner: this.winnerPid });
    this.pushState();
  }

  teamKills(team) {
    let n = 0;
    for (const p of this.players.values()) if (p.team === team) n += p.kills;
    return n;
  }

  ranked() {
    return [...this.players.values()].sort(
      (a, b) => b.kills - a.kills || a.deaths - b.deaths || a.badge - b.badge,
    );
  }

  // Called a few times per second by the server.
  tick() {
    const t = this.now();
    let changed = false;
    for (const p of this.players.values()) {
      if (p.reloadingUntil && t >= p.reloadingUntil) {
        finishReload(p);
        this.pushPrivate(p);
      }
      if (!p.alive && p.respawnAt && t >= p.respawnAt && this.phase === 'playing') {
        p.alive = true;
        p.hp = GAME.maxHealth;
        p.respawnAt = 0;
        p.protectedUntil = t + GAME.spawnProtectionMs;
        p.ammo = freshAmmo();
        p.reloadingUntil = 0;
        this.broadcast({ t: 'event', kind: 'respawn', pid: p.pid });
        this.pushPrivate(p);
        changed = true;
      }
    }
    if (this.phase === 'playing' && t >= this.endsAt) this.end('time');
    else if (changed) this.pushState();
  }

  // ---------- combat ----------

  switchWeapon(pid, weaponId) {
    const p = this.players.get(pid);
    if (!p || !WEAPONS[weaponId] || p.weapon === weaponId) return;
    p.weapon = weaponId;
    p.reloadingUntil = 0; // switching cancels a reload
    this.pushPrivate(p);
  }

  reload(pid, source = 'unknown') {
    const p = this.players.get(pid);
    if (!p || !p.alive || p.reloadingUntil) return;
    const w = WEAPONS[p.weapon];
    const a = p.ammo[p.weapon];
    if (a.mag >= w.magSize || a.reserve <= 0) return this.pushPrivate(p);
    p.reloadingUntil = this.now() + w.reloadMs;
    this.log({ type: 'reload', pid, weapon: p.weapon, source, magBefore: a.mag });
    this.pushPrivate(p);
  }

  // hit: null for a miss, or { badge, size } where size is the badge's
  // apparent size in the shooter's camera frame (used for damage falloff).
  // diag: optional aiming diagnostics from the phone, logged for playtests.
  fire(pid, { weapon, hit, diag } = {}) {
    const p = this.players.get(pid);
    if (!p) return;
    const out = this.resolveFire(p, weapon, hit);
    this.log({
      type: 'fire', pid, badge: p.badge, weapon, phase: this.phase, result: out.result,
      target: hit ? (hit.pid != null ? String(hit.pid) : Number(hit.badge)) : null,
      size: hit ? Number(hit.size) || 0 : null,
      zone: out.zone ?? null, method: hit ? cleanMethod(hit.method) : null,
      dmg: out.dmg ?? null, diag,
    });
  }

  // Returns { result, dmg? }. result is one of:
  //   miss, practice, hit, kill, shielded, no-target, friendly,
  //   rejected:ended | rejected:dead | rejected:weapon | rejected:reloading |
  //   rejected:empty | rejected:rate
  resolveFire(p, weapon, hit) {
    const pid = p.pid;
    const t = this.now();
    if (this.phase === 'ended') return { result: 'rejected:ended' };
    const reject = (why) => { this.pushPrivate(p); return { result: `rejected:${why}` }; };
    if (!p.alive) return reject('dead');
    if (weapon !== p.weapon) return reject('weapon');
    if (p.reloadingUntil) return reject('reloading');

    const w = WEAPONS[p.weapon];
    const a = p.ammo[p.weapon];
    if (a.mag <= 0) return reject('empty');
    if (t - p.lastFireAt < w.fireDelayMs * FIRE_RATE_TOLERANCE) return reject('rate');

    a.mag -= 1;
    p.lastFireAt = t;

    if (!hit) return { result: 'miss' };
    if (this.phase !== 'playing') return { result: 'practice' };

    // Body mode names the player directly; badge mode names a badge number.
    const target = hit.pid != null
      ? this.players.get(String(hit.pid))
      : [...this.players.values()].find((x) => x.badge === Number(hit.badge) && x.connected);
    if (!target || !target.connected || target.pid === pid || !target.alive) return { result: 'no-target' };
    if (this.settings.teams && p.team && p.team === target.team) return { result: 'friendly' };
    if (t < target.protectedUntil) {
      this.send(pid, { t: 'event', kind: 'shielded', target: target.pid });
      return { result: 'shielded' };
    }
    // A shooter who fires is no longer spawn protected.
    p.protectedUntil = 0;

    const size = Math.min(1, Math.max(0, Number(hit.size) || 0));
    const zone = this.settings.mode === 'body' && ZONES.includes(hit.zone) ? hit.zone : 'body';
    const dmg = Math.max(1, Math.round(damageFor(p.weapon, size) * BODY.zoneDamage[zone]));
    target.hp = Math.max(0, target.hp - dmg);
    target.lastHitBy = pid;

    if (target.hp <= 0) {
      target.alive = false;
      target.deaths += 1;
      target.respawnAt = t + GAME.respawnSeconds * 1000;
      target.reloadingUntil = 0;
      p.kills += 1;
      this.broadcast({ t: 'event', kind: 'kill', by: pid, target: target.pid, weapon: p.weapon, dmg, zone });
      this.pushState();
      const limitHit = this.settings.teams && p.team
        ? this.teamKills(p.team) >= GAME.teamKillLimit
        : p.kills >= GAME.killLimit;
      if (limitHit) this.end('killLimit');
      return { result: 'kill', dmg, zone };
    }
    this.broadcast({ t: 'event', kind: 'hit', by: pid, target: target.pid, weapon: p.weapon, dmg, hp: target.hp, zone });
    this.pushState();
    return { result: 'hit', dmg, zone };
  }

  // Periodic phone health report (detection speed, camera size, etc.).
  diag(pid, diag) {
    if (this.players.has(pid)) this.log({ type: 'diag', pid, diag });
  }

  // ---------- state out ----------

  reject(pid, msg) {
    this.send(pid, { t: 'error', msg });
  }

  publicState() {
    return {
      code: this.code,
      phase: this.phase,
      hostPid: this.hostPid,
      endsAt: this.endsAt,
      serverNow: this.now(),
      winner: this.winnerPid,
      winnerTeam: this.winnerTeam,
      killLimit: this.settings.teams ? GAME.teamKillLimit : GAME.killLimit,
      settings: { ...this.settings },
      players: [...this.players.values()].map((p) => ({
        pid: p.pid, name: p.name, badge: p.badge, connected: p.connected,
        hp: p.hp, alive: p.alive, kills: p.kills, deaths: p.deaths,
        respawnAt: p.respawnAt, protectedUntil: p.protectedUntil,
        team: p.team, scanned: !!p.signature, signature: p.signature,
      })),
    };
  }

  pushState() {
    this.broadcast({ t: 'state', room: this.publicState() });
  }

  privateState(p) {
    return {
      weapon: p.weapon,
      ammo: structuredClone(p.ammo),
      reloadingUntil: p.reloadingUntil,
      serverNow: this.now(),
    };
  }

  pushPrivate(p) {
    this.send(p.pid, { t: 'you', you: this.privateState(p) });
  }
}

function cleanMethod(m) {
  return ['badge', 'outfit', 'solo', 'team'].includes(m) ? m : 'badge';
}

// An outfit signature: { upper: [15 numbers], lower?: [...], arms?: [...] }.
export function cleanSignature(sig) {
  if (!sig || typeof sig !== 'object') return null;
  const out = {};
  for (const r of REGIONS) {
    const h = sig[r];
    if (h == null) continue;
    if (!Array.isArray(h) || h.length !== BINS) return null;
    const nums = h.map(Number);
    if (nums.some((x) => !Number.isFinite(x) || x < 0 || x > 1)) return null;
    out[r] = nums.map((x) => Math.round(x * 1000) / 1000);
  }
  return out.upper ? out : null;
}

function freshAmmo() {
  const ammo = {};
  for (const id of WEAPON_ORDER) ammo[id] = { mag: WEAPONS[id].magSize, reserve: WEAPONS[id].reserve };
  return ammo;
}

function finishReload(p) {
  const w = WEAPONS[p.weapon];
  const a = p.ammo[p.weapon];
  const need = w.magSize - a.mag;
  const take = Math.min(need, a.reserve);
  a.mag += take;
  a.reserve -= take;
  p.reloadingUntil = 0;
}

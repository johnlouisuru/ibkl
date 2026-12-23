// Shared game rules. Imported by both the browser client and the Node server,
// so the server can validate exactly what the client is allowed to do.

export const GAME = {
  maxHealth: 100,
  matchSeconds: 300,        // 5 minute rounds (battery + heat friendly)
  killLimit: 15,            // first to 15 eliminations wins early
  respawnSeconds: 6,
  spawnProtectionMs: 2500,  // can't be hit right after respawning
  minBadge: 1,
  maxBadge: 12,
  maxPlayersPerRoom: 12,
  teamKillLimit: 25,        // team mode: first team to 25 eliminations wins
  // ArUco dictionary used for player badges. 36h12 has a large hamming
  // distance, so random patterns in the scene almost never read as a badge.
  markerDictionary: 'ARUCO_MIP_36h12',
  markerMaxHamming: 5,
};

// Sci-fi blasters rather than realistic firearms: safer to play in public
// and easier to get through app store review.
//
// damage      base damage per shot at close range
// fireDelayMs minimum time between shots
// hitbox      how much the badge outline is enlarged for hit testing
//             (bigger = more forgiving aim; the badge sits on the torso)
// falloff     damage multiplier by apparent badge size (sqrt(area) / long side
//             of the camera frame). >= near → full damage, <= far → min.
//
// Size → distance for a LARGE badge (13.6 cm black square) on a typical
// ~65° phone camera:  size ≈ BADGE_SIZE_AT_1M / metres
//   1 m ≈ 0.107   2 m ≈ 0.054   3 m ≈ 0.036   4 m ≈ 0.027   4.5 m ≈ 0.024
// Everyone should wear the same badge size, or damage won't be fair.
export const BADGE_SIZE_AT_1M = 0.107;
export const BADGE_METRES = 0.136;  // black square of a large printed badge
const m = (metres) => BADGE_SIZE_AT_1M / metres;

export const WEAPONS = {
  pistol: {
    id: 'pistol', name: 'Pulse Pistol', slot: 1,
    damage: 25, magSize: 12, reserve: 48,
    fireDelayMs: 260, auto: false, reloadMs: 1100,
    hitbox: 1.8,
    falloff: { near: m(2), far: m(4.5), min: 0.6 },   // full damage to 2 m
  },
  rifle: {
    id: 'rifle', name: 'Ion Rifle', slot: 2,
    damage: 11, magSize: 30, reserve: 90,
    fireDelayMs: 110, auto: true, reloadMs: 1800,
    hitbox: 1.6,
    falloff: { near: m(2.5), far: m(5), min: 0.75 },  // the long-range gun
  },
  shotgun: {
    id: 'shotgun', name: 'Scatter Blaster', slot: 3,
    damage: 70, magSize: 5, reserve: 20,
    fireDelayMs: 800, auto: false, reloadMs: 2200,
    hitbox: 2.6,
    falloff: { near: m(1.5), far: m(3), min: 0.2 },   // close-quarters gun
  },
};

// Rough distance estimate from apparent badge size (for logs and reports).
export function estimateMetres(sizeRatio) {
  return sizeRatio > 0 ? BADGE_SIZE_AT_1M / sizeRatio : Infinity;
}

export const WEAPON_ORDER = ['pistol', 'rifle', 'shotgun'];

// Body mode: hit anywhere on a person, identified by badge, outfit or teams.
export const BODY = {
  zoneDamage: { head: 2.0, body: 1.0, limb: 0.7 },
  // Body hit areas are enlarged by this factor per weapon (shotgun = spread).
  forgive: { pistol: 1.1, rifle: 1.0, shotgun: 1.35 },
  // Typical adult sizes, used to turn body size on screen into distance.
  torsoMetres: 0.5,       // shoulder-centre to hip-centre
  shoulderMetres: 0.4,
  minVisibility: 0.5,     // ignore body points the model isn't sure about
  minCoreVisibility: 0.75, // head + shoulders must be this certain to count as a person
  detectConfidence: 0.6,  // model's own person-detection threshold (0.5 let a few ghosts through)
  maxPoses: 4,
  poseIntervalMs: 40,     // up to ~25 body scans per second, cycling 3 views
  // Outfit matching: similarity 0..1 per candidate. Accept the best match
  // only if it is good enough AND clearly better than the runner-up;
  // otherwise the target is "unidentified" and the shot does no damage.
  matchMin: 0.7,
  matchMargin: 0.1,
  scanSamples: 12,        // frames averaged when scanning a player's outfit
};

export const ZONES = Object.keys(BODY.zoneDamage);

export function damageFor(weaponId, sizeRatio) {
  const w = WEAPONS[weaponId];
  if (!w) return 0;
  const s = Number.isFinite(sizeRatio) ? sizeRatio : 0;
  const { near, far, min } = w.falloff;
  const t = Math.min(1, Math.max(0, (s - far) / (near - far)));
  return Math.round(w.damage * (min + (1 - min) * t));
}

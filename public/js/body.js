// Body mode maths. Pure functions (no DOM), so they're unit-testable.
//
// Input: pose landmarks from MediaPipe (33 points, x/y normalised 0..1,
// visibility 0..1). Output: hit zones in frame pixels, a distance estimate,
// and an "outfit signature" used to tell players apart.

import { BODY, BADGE_METRES } from './config.js';
import { centroid, pointInPolygon, scalePolygon } from './geometry.js';

// MediaPipe pose landmark indices
export const LM = {
  nose: 0, lEar: 7, rEar: 8,
  lShoulder: 11, rShoulder: 12, lElbow: 13, rElbow: 14, lWrist: 15, rWrist: 16,
  lHip: 23, rHip: 24, lKnee: 25, rKnee: 26, lAnkle: 27, rAnkle: 28,
};

export const SKELETON = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [11, 13], [13, 15], [12, 14], [14, 16],
  [23, 25], [25, 27], [24, 26], [26, 28],
];

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

// Landmarks (normalised) → pixel points, null where not visible enough.
export function toPixels(landmarks, W, H, minVis = BODY.minVisibility) {
  return landmarks.map((l) => ((l.visibility ?? 1) >= minVis ? { x: l.x * W, y: l.y * H } : null));
}

// Reject "ghost" bodies the model sometimes finds in busy textures (leaves,
// patterned walls). A real person has confident head and shoulder points,
// a head above the shoulders, hips below them, and human proportions.
export function plausibleBody(landmarks, W, H) {
  const vis = (i) => landmarks[i]?.visibility ?? 0;
  const px = (i) => ({ x: landmarks[i].x * W, y: landmarks[i].y * H });
  const upper = (vis(LM.nose) + vis(LM.lShoulder) + vis(LM.rShoulder)) / 3;
  if (upper < BODY.minCoreVisibility) return { ok: false, reason: 'weak' };
  const ls = px(LM.lShoulder), rs = px(LM.rShoulder), nose = px(LM.nose);
  const sw = dist(ls, rs);
  const sm = mid(ls, rs);
  if (sw < 6) return { ok: false, reason: 'tiny' };
  // head must sit above the shoulder line, not too far above
  const up = sm.y - nose.y;
  if (up < 0.15 * sw || up > 2.5 * sw) return { ok: false, reason: 'head' };
  if (vis(LM.lEar) > 0.5 && vis(LM.rEar) > 0.5 && dist(px(LM.lEar), px(LM.rEar)) > 1.1 * sw) return { ok: false, reason: 'head-size' };
  const hipsSeen = vis(LM.lHip) > 0.5 && vis(LM.rHip) > 0.5;
  if (hipsSeen) {
    const hm = mid(px(LM.lHip), px(LM.rHip));
    const torso = hm.y - sm.y;
    if (torso < 0.6 * sw || torso > 4 * sw) return { ok: false, reason: 'torso' };
    if (dist(px(LM.lHip), px(LM.rHip)) > 1.6 * sw) return { ok: false, reason: 'hips' };
  }
  return { ok: true, reason: '' };
}

// Build hit zones for one person. Returns null if there isn't enough body
// visible (both shoulders are required).
export function buildZones(landmarks, W, H) {
  const p = toPixels(landmarks, W, H);
  const ls = p[LM.lShoulder], rs = p[LM.rShoulder];
  if (!ls || !rs) return null;
  const lh = p[LM.lHip], rh = p[LM.rHip];
  const shoulderMid = mid(ls, rs);
  const hipMid = lh && rh ? mid(lh, rh) : null;
  const shoulderW = dist(ls, rs);
  const torsoLen = hipMid ? dist(shoulderMid, hipMid) : 0;
  // Scale survives a sideways-on body (narrow shoulders) via the torso length.
  const scale = Math.max(shoulderW, 0.75 * torsoLen, 1);

  // Torso: shoulders + hips, or a box hanging below the shoulders if the
  // hips are out of frame (close-up).
  const torso = hipMid
    ? [ls, rs, rh, lh]
    : [ls, rs, { x: rs.x, y: rs.y + scale * 1.2 }, { x: ls.x, y: ls.y + scale * 1.2 }];

  // Head: centred between the ears (or on the nose), sized from ear distance.
  const le = p[LM.lEar], re = p[LM.rEar], nose = p[LM.nose];
  let head = null;
  const headBase = le && re ? mid(le, re) : nose;
  if (headBase) {
    const r = Math.max(le && re ? 0.65 * dist(le, re) : 0, 0.22 * scale);
    head = { c: { x: headBase.x, y: headBase.y - 0.2 * r }, r };
  }

  const limbs = [];
  const cap = (a, b, k) => { if (p[a] && p[b]) limbs.push({ a: p[a], b: p[b], r: k * scale }); };
  cap(LM.lShoulder, LM.lElbow, 0.1); cap(LM.rShoulder, LM.rElbow, 0.1);
  cap(LM.lElbow, LM.lWrist, 0.08); cap(LM.rElbow, LM.rWrist, 0.08);
  cap(LM.lHip, LM.lKnee, 0.14); cap(LM.rHip, LM.rKnee, 0.14);
  cap(LM.lKnee, LM.lAnkle, 0.1); cap(LM.rKnee, LM.rAnkle, 0.1);

  const pts = p.filter(Boolean);
  const bbox = {
    x0: Math.min(...pts.map((q) => q.x)), y0: Math.min(...pts.map((q) => q.y)),
    x1: Math.max(...pts.map((q) => q.x)), y1: Math.max(...pts.map((q) => q.y)),
  };
  if (head) bbox.y0 = Math.min(bbox.y0, head.c.y - head.r);

  return { points: p, torso, head, limbs, scale, shoulderW, torsoLen, bbox };
}

function distToSegment(pt, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2));
  return Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
}

// Which zone of this person is at `aim`? 'head' | 'body' | 'limb' | null
export function zoneAt(zones, aim, forgive = 1) {
  if (zones.head && dist(aim, zones.head.c) <= zones.head.r * forgive) return 'head';
  if (pointInPolygon(aim, scalePolygon(zones.torso, 1.1 * forgive))) return 'body';
  for (const l of zones.limbs) if (distToSegment(aim, l.a, l.b) <= l.r * forgive) return 'limb';
  return null;
}

// Apparent size expressed as a "badge-equivalent" size ratio, so the same
// damage falloff curves work in both modes (see config.js).
export function bodySizeRatio(zones, W, H) {
  const metresPerPx = zones.torsoLen > 0
    ? BODY.torsoMetres / zones.torsoLen
    : BODY.shoulderMetres / Math.max(zones.shoulderW, 1);
  // How many pixels a badge would cover at this person's distance.
  return BADGE_METRES / metresPerPx / Math.max(W, H);
}

// ---------- outfit signature ----------
//
// For each body region (shirt, trousers, sleeves) we build a small colour
// histogram: 12 hue bins for coloured clothing + 3 brightness bins (dark,
// mid, light) for black/grey/white clothing. Soft binning means a small
// lighting change shifts weight gradually instead of jumping bins.

export const BINS = 15;
export const REGIONS = ['upper', 'lower', 'arms'];
const REGION_WEIGHT = { upper: 0.5, lower: 0.35, arms: 0.15 };
const MIN_SAMPLES = 6;

function addColour(hist, r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const v = max / 255;
  const s = max ? (max - min) / max : 0;
  // Chromatic weight rises with saturation and brightness.
  const chroma = Math.min(1, Math.max(0, (s - 0.18) / 0.2)) * Math.min(1, Math.max(0, (v - 0.12) / 0.15));
  if (chroma > 0) {
    let h;
    const d = max - min;
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = ((h * 60) + 360) % 360;
    const f = h / 30 - 0.5;                     // soft between two hue bins
    const i0 = Math.floor(f), t = f - i0;
    hist[(i0 + 12) % 12] += chroma * (1 - t);
    hist[(i0 + 13) % 12] += chroma * t;
  }
  if (chroma < 1) {
    const w = 1 - chroma;
    const centres = [0.12, 0.45, 0.82];         // dark, mid, light
    const ws = centres.map((c) => Math.max(0, 1 - Math.abs(v - c) / 0.35));
    const sum = ws.reduce((a, x) => a + x, 0) || 1;
    ws.forEach((x, k) => { hist[12 + k] += (w * x) / sum; });
  }
}

// Red vs Blue: read the team straight from the shirt colour.
// Hue bin i covers (i*30 .. i*30+30)° shifted by 15°, so red sits in bins
// 11 & 0 (plus some of 10 and a little of 1 for crimson/orange-red), blue in 6–8
// (plus some cyan-ish 5). Needs a clear majority: a white, black or
// multi-colour shirt gives null and the game falls back to outfit scans.
export const SHIRT_MIN = 0.35, SHIRT_OTHER_MAX = 0.15;
export function teamFromShirt(sig) {
  const h = sig?.upper;
  if (!h) return null;
  const red = h[11] + h[0] + 0.5 * h[10] + 0.25 * h[1];
  const blue = h[6] + h[7] + h[8] + 0.5 * h[5];
  if (red >= SHIRT_MIN && blue < SHIRT_OTHER_MAX) return 'red';
  if (blue >= SHIRT_MIN && red < SHIRT_OTHER_MAX) return 'blue';
  return null;
}

// Sample points for each region, in frame pixels.
export function samplePoints(zones) {
  const out = { upper: [], lower: [], arms: [] };
  const [a, b, c, d] = zones.torso; // ls, rs, rh, lh
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) {
      const u = 0.2 + (0.6 * i) / 5, v = 0.15 + (0.65 * j) / 5;
      const top = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
      const bot = { x: d.x + (c.x - d.x) * u, y: d.y + (c.y - d.y) * u };
      out.upper.push({ x: top.x + (bot.x - top.x) * v, y: top.y + (bot.y - top.y) * v });
    }
  }
  const P = zones.points;
  const along = (i, j, list) => {
    if (!P[i] || !P[j]) return;
    for (let k = 0; k < 8; k++) {
      const t = 0.15 + (0.7 * k) / 7;
      list.push({ x: P[i].x + (P[j].x - P[i].x) * t, y: P[i].y + (P[j].y - P[i].y) * t });
    }
  };
  along(LM.lHip, LM.lKnee, out.lower); along(LM.rHip, LM.rKnee, out.lower);
  along(LM.lShoulder, LM.lElbow, out.arms); along(LM.rShoulder, LM.rElbow, out.arms);
  return out;
}

// image: { width, height, data } (RGBA). sx, sy: frame px → image px.
export function signatureFromImage(zones, image, sx, sy) {
  const sig = {};
  const pts = samplePoints(zones);
  for (const region of REGIONS) {
    const hist = new Array(BINS).fill(0);
    let n = 0;
    for (const q of pts[region]) {
      const x = Math.round(q.x * sx), y = Math.round(q.y * sy);
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
      const i = (y * image.width + x) * 4;
      addColour(hist, image.data[i], image.data[i + 1], image.data[i + 2]);
      n++;
    }
    if (n >= MIN_SAMPLES) sig[region] = normalise(hist);
  }
  return sig.upper ? sig : null;
}

function normalise(h) {
  const s = h.reduce((a, x) => a + x, 0) || 1;
  return h.map((x) => Math.round((x / s) * 1000) / 1000);
}

// Average several signatures (scan-in collects a dozen frames).
export function averageSignatures(list) {
  const out = {};
  for (const region of REGIONS) {
    const hs = list.map((s) => s?.[region]).filter(Boolean);
    if (hs.length) out[region] = normalise(hs.reduce((acc, h) => acc.map((x, i) => x + h[i]), new Array(BINS).fill(0)));
  }
  return out.upper ? out : null;
}

// 0..1, Bhattacharyya coefficient averaged over regions both sides have.
export function similarity(a, b) {
  let total = 0, weight = 0;
  for (const region of REGIONS) {
    if (!a?.[region] || !b?.[region]) continue;
    let bc = 0;
    for (let i = 0; i < BINS; i++) bc += Math.sqrt(a[region][i] * b[region][i]);
    total += REGION_WEIGHT[region] * bc;
    weight += REGION_WEIGHT[region];
  }
  return weight ? total / weight : 0;
}

// candidates: [{ pid, signature }]. Returns { pid, score, margin } where pid
// is null when the best match isn't confident enough.
// candidates: every player this person could be. One without a signature
// (not scanned yet) could be the person we're looking at, so then nobody
// is named: a wrong name would hurt the wrong player.
export function identify(sig, candidates, { min = BODY.matchMin, margin = BODY.matchMargin } = {}) {
  const unscanned = candidates.filter((c) => !c.signature).map((c) => c.pid);
  const scored = candidates
    .filter((c) => c.signature)
    .map((c) => ({ pid: c.pid, score: similarity(sig, c.signature) }))
    .sort((x, y) => y.score - x.score);
  if (!scored.length) return { pid: null, score: 0, margin: 0, unscanned };
  const best = scored[0];
  const gap = scored.length > 1 ? best.score - scored[1].score : 1;
  const ok = best.score >= min && gap >= margin && !unscanned.length;
  return { pid: ok ? best.pid : null, bestPid: best.pid, score: best.score, margin: gap, unscanned };
}

// Is a badge (by its corners) on this person?
export function badgeOnPerson(zones, badgeCorners) {
  const c = centroid(badgeCorners);
  const { x0, y0, x1, y1 } = zones.bbox;
  const pad = zones.scale * 0.2;
  return c.x >= x0 - pad && c.x <= x1 + pad && c.y >= y0 - pad && c.y <= y1 + pad;
}

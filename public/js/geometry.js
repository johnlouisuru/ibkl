// Pure geometry helpers for aiming. No DOM here, so they're unit-testable.

export function centroid(pts) {
  let x = 0, y = 0;
  for (const p of pts) { x += p.x; y += p.y; }
  return { x: x / pts.length, y: y / pts.length };
}

// Shoelace formula; corners from the detector are ordered around the square.
export function polygonArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

export function scalePolygon(pts, k) {
  const c = centroid(pts);
  return pts.map((p) => ({ x: c.x + (p.x - c.x) * k, y: c.y + (p.y - c.y) * k }));
}

export function pointInPolygon(pt, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

// Badge size relative to the camera frame: ~0.10 at arm's length, ~0.03 far away.
export function sizeRatio(corners, frameW, frameH) {
  return Math.sqrt(polygonArea(corners)) / Math.max(frameW, frameH);
}

// Pick the badge the crosshair (frame centre) is on.
// candidates: [{ id, corners }], hitbox: enlargement factor for the weapon.
// Returns { id, size, distance } or null. When several overlap, the one whose
// centre is closest to the crosshair wins.
export function findTarget(candidates, frameW, frameH, hitbox, isValidId = () => true) {
  const aim = { x: frameW / 2, y: frameH / 2 };
  let best = null;
  for (const m of candidates) {
    if (!isValidId(m.id)) continue;
    if (!pointInPolygon(aim, scalePolygon(m.corners, hitbox))) continue;
    const c = centroid(m.corners);
    const d = Math.hypot(c.x - aim.x, c.y - aim.y);
    if (!best || d < best.distance) best = { id: m.id, size: sizeRatio(m.corners, frameW, frameH), distance: d };
  }
  return best;
}

// How far the crosshair was from the nearest shootable badge, in units of
// that weapon's hit area: <= 1 is roughly inside, 1–1.5 is a near miss.
// Used for playtest diagnostics. Returns null if no shootable badge is visible.
export function aimOffset(candidates, frameW, frameH, hitbox, isValidId = () => true) {
  const aim = { x: frameW / 2, y: frameH / 2 };
  let best = null;
  for (const m of candidates) {
    if (!isValidId(m.id)) continue;
    const c = centroid(m.corners);
    const half = (Math.sqrt(polygonArea(m.corners)) * hitbox) / 2;
    const d = Math.max(Math.abs(c.x - aim.x), Math.abs(c.y - aim.y)) / half;
    if (best === null || d < best) best = d;
  }
  return best;
}

// Map a point in a video frame to screen pixels when the video is drawn with
// CSS object-fit: cover (scaled to fill, centred, edges cropped).
export function coverTransform(frameW, frameH, screenW, screenH) {
  const s = Math.max(screenW / frameW, screenH / frameH);
  const ox = (screenW - frameW * s) / 2;
  const oy = (screenH - frameH * s) / 2;
  return (p) => ({ x: p.x * s + ox, y: p.y * s + oy });
}

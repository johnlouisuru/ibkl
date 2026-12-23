// Renders printable badges into synthetic camera frames and checks that the
// detector reads the right badge number, and that aiming logic hits/misses.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';
import { GAME } from '../public/js/config.js';
import { findTarget, sizeRatio } from '../public/js/geometry.js';

const require = createRequire(import.meta.url);
const { AR } = require('js-aruco2/src/aruco.js');
const { CV } = require('js-aruco2/src/cv.js');

// Load the same classic-script detector the browser worker uses.
const sandbox = {};
vm.runInNewContext(fs.readFileSync(new URL('../public/js/badge-detector.js', import.meta.url), 'utf8'), sandbox);

const dict = new AR.Dictionary(GAME.markerDictionary);
const raw = sandbox.createBadgeDetector(AR, CV, { dictionary: GAME.markerDictionary, maxHamming: GAME.markerMaxHamming });
// Copy results out of the vm realm so deepEqual compares plain arrays.
const detector = { detect: (img) => Array.from(raw.detect(img)) };

// Draw marker `id` (white quiet zone + black border + data cells) into an
// RGBA frame at (x0, y0), rotated by `angle` radians, cell size `cell` px.
function frameWithMarkers(W, H, markers, bg = 200) {
  const data = new Uint8ClampedArray(W * H * 4).fill(bg);
  for (const { id, x0, y0, cell, angle = 0 } of markers) {
    const svgCells = dict.markSize + 2;              // quiet zone + border + bits
    const bits = dict.codeList[id];                  // binary string, row-major
    const inner = dict.markSize - 2;
    const size = svgCells * cell;
    const cx = x0 + size / 2, cy = y0 + size / 2;
    const cos = Math.cos(-angle), sin = Math.sin(-angle);
    const r = size * 0.75;
    for (let y = Math.floor(cy - r); y < cy + r; y++) {
      for (let x = Math.floor(cx - r); x < cx + r; x++) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        // inverse-rotate the pixel into marker space
        const dx = x - cx, dy = y - cy;
        const mx = (dx * cos - dy * sin + size / 2) / cell;
        const my = (dx * sin + dy * cos + size / 2) / cell;
        if (mx < 0 || my < 0 || mx >= svgCells || my >= svgCells) continue;
        const gx = Math.floor(mx), gy = Math.floor(my);
        let v = 255;                                         // quiet zone
        if (gx >= 1 && gy >= 1 && gx < svgCells - 1 && gy < svgCells - 1) {
          v = 0;                                             // black border
          const bx = gx - 2, by = gy - 2;
          if (bx >= 0 && by >= 0 && bx < inner && by < inner && bits[by * inner + bx] === '1') v = 255;
        }
        const i = (y * W + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = v;
        data[i + 3] = 255;
      }
    }
  }
  return { width: W, height: H, data };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

console.log('detection');

test('reads every badge number 1..12', () => {
  for (let id = GAME.minBadge; id <= GAME.maxBadge; id++) {
    const img = frameWithMarkers(640, 480, [{ id, x0: 200, y0: 120, cell: 20 }]);
    const found = detector.detect(img).map((m) => m.id);
    assert.deepEqual(found, [id], `badge ${id}`);
  }
});

test('reads a tilted badge', () => {
  const img = frameWithMarkers(640, 480, [{ id: 7, x0: 220, y0: 140, cell: 16, angle: 0.5 }]);
  assert.deepEqual(detector.detect(img).map((m) => m.id), [7]);
});

test('reads a far-away badge (3 px per cell, 24 px wide)', () => {
  const img = frameWithMarkers(720, 540, [{ id: 3, x0: 330.3, y0: 240.6, cell: 3 }]);
  assert.deepEqual(detector.detect(img).map((m) => m.id), [3]);
});

test('reads two players in one frame', () => {
  const img = frameWithMarkers(800, 480, [
    { id: 2, x0: 60, y0: 120, cell: 18 },
    { id: 9, x0: 480, y0: 140, cell: 18 },
  ]);
  assert.deepEqual(detector.detect(img).map((m) => m.id).sort((a, b) => a - b), [2, 9]);
});

test('empty scene gives no badges', () => {
  assert.equal(detector.detect(frameWithMarkers(640, 480, [])).length, 0);
});

test('busy checkerboard-like scenes give no phantom badges', () => {
  let seed = 1;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let phantoms = 0;
  for (let s = 0; s < 40; s++) {
    const W = 640, H = 480, block = 4 + (s % 12) * 2, cols = Math.ceil(W / block);
    const cells = Array.from({ length: cols * Math.ceil(H / block) }, () => (rnd() < 0.5 ? 0 : 255));
    const data = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const v = cells[Math.floor(y / block) * cols + Math.floor(x / block)], i = (y * W + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
    }
    phantoms += detector.detect({ width: W, height: H, data }).length;
  }
  assert.equal(phantoms, 0);
});

console.log('aiming');

const W = 640, H = 480;
// Badge centred on the crosshair.
const centred = detector.detect(frameWithMarkers(W, H, [{ id: 4, x0: W / 2 - 100, y0: H / 2 - 100, cell: 20 }]));
// Badge off to the left.
const offside = detector.detect(frameWithMarkers(W, H, [{ id: 4, x0: 20, y0: 160, cell: 12 }]));

test('crosshair on badge is a hit', () => {
  const t = findTarget(centred, W, H, 1.0);
  assert.equal(t?.id, 4);
  assert.ok(t.size > 0.2 && t.size < 0.4, `size ${t.size}`);
});

test('crosshair away from badge is a miss', () => {
  assert.equal(findTarget(offside, W, H, 1.8), null);
});

test('badges not in the room are ignored', () => {
  assert.equal(findTarget(centred, W, H, 1.0, (id) => id !== 4), null);
});

test('enlarged hitbox forgives a near miss', () => {
  // Badge whose edge is just right of the crosshair.
  const near = detector.detect(frameWithMarkers(W, H, [{ id: 5, x0: W / 2 + 10, y0: H / 2 - 50, cell: 10 }]));
  assert.equal(findTarget(near, W, H, 1.0), null);
  assert.equal(findTarget(near, W, H, 2.6)?.id, 5);
});

test('size ratio shrinks with distance', () => {
  const big = sizeRatio(centred[0].corners, W, H);
  const small = sizeRatio(offside[0].corners, W, H);
  assert.ok(big > small);
});

console.log(`\n${passed} detection tests passed\n`);

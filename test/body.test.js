// Body mode: hit zones, distance estimate, outfit signatures and matching.
import assert from 'node:assert/strict';
import { buildZones, zoneAt, bodySizeRatio, signatureFromImage, averageSignatures, identify, similarity, badgeOnPerson, plausibleBody, teamFromShirt, LM } from '../public/js/body.js';
import { estimateMetres, BODY } from '../public/js/config.js';

const W = 960, H = 540;

// A standing person facing the camera. cx, cy = chest centre (px),
// s = shoulder width (px). Returns MediaPipe-style normalised landmarks.
function person(cx, cy, s, hidden = []) {
  const P = Array.from({ length: 33 }, () => ({ x: cx / W, y: cy / H, visibility: 0.1 }));
  const set = (i, x, y) => { P[i] = { x: (cx + x * s) / W, y: (cy + y * s) / H, visibility: hidden.includes(i) ? 0.1 : 0.99 }; };
  set(LM.nose, 0, -0.85); set(LM.lEar, 0.18, -0.9); set(LM.rEar, -0.18, -0.9);
  set(LM.lShoulder, 0.5, -0.5); set(LM.rShoulder, -0.5, -0.5);
  set(LM.lElbow, 0.62, 0.1); set(LM.rElbow, -0.62, 0.1);
  set(LM.lWrist, 0.66, 0.6); set(LM.rWrist, -0.66, 0.6);
  set(LM.lHip, 0.3, 0.75); set(LM.rHip, -0.3, 0.75);
  set(LM.lKnee, 0.3, 1.6); set(LM.rKnee, -0.3, 1.6);
  set(LM.lAnkle, 0.3, 2.4); set(LM.rAnkle, -0.3, 2.4);
  return P;
}

// Paint a person's clothes into an RGBA image: shirt (torso + upper arms),
// trousers (hips to ankles), background grey. `light` scales brightness.
function paint(zones, shirt, trousers, { light = 1, noise = 0, seed = 1 } = {}) {
  const data = new Uint8ClampedArray(W * H * 4);
  let r = seed;
  const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 2 * noise;
  const P = zones.points;
  const ls = P[LM.lShoulder], rs = P[LM.rShoulder], lh = P[LM.lHip], la = P[LM.lAnkle];
  const xMin = Math.min(rs.x, ls.x) - zones.scale * 0.2, xMax = Math.max(rs.x, ls.x) + zones.scale * 0.2;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let c = [120, 125, 118];
    if (x >= xMin && x <= xMax && y >= ls.y && y < lh.y) c = shirt;
    else if (x >= xMin && x <= xMax && y >= lh.y && y <= la.y) c = trousers;
    const i = (y * W + x) * 4;
    for (let k = 0; k < 3; k++) data[i + k] = c[k] * light + rnd();
    data[i + 3] = 255;
  }
  return { width: W, height: H, data };
}

let passed = 0;
function test(name, fn) { fn(); passed++; console.log(`  ok  ${name}`); }
console.log('body zones');

const z = buildZones(person(480, 220, 120), W, H);

test('aim on chest = body, on face = head, on thigh = limb, beside = miss', () => {
  assert.equal(zoneAt(z, { x: 480, y: 250 }), 'body');
  assert.equal(zoneAt(z, { x: 480, y: 220 - 0.9 * 120 }), 'head');
  assert.equal(zoneAt(z, { x: 480 + 0.3 * 120, y: 220 + 1.2 * 120 }), 'limb');
  assert.equal(zoneAt(z, { x: 480 + 1.5 * 120, y: 250 }), null);
});

test('shotgun forgiveness turns a near miss into a hit', () => {
  const nearMiss = { x: 480 + 0.42 * 120, y: 220 + 0.65 * 120 }; // just beside the hip
  assert.equal(zoneAt(z, nearMiss, BODY.forgive.rifle), null);
  assert.ok(zoneAt(z, nearMiss, BODY.forgive.shotgun));
});

test('no shoulders visible → no body', () => {
  assert.equal(buildZones(person(480, 220, 120, [LM.lShoulder]), W, H), null);
});

test('close-up without hips still has a torso hit area', () => {
  const close = buildZones(person(480, 300, 300, [LM.lHip, LM.rHip, LM.lKnee, LM.rKnee, LM.lAnkle, LM.rAnkle]), W, H);
  assert.equal(zoneAt(close, { x: 480, y: 330 }), 'body');
});

test('distance estimate from body size', () => {
  for (const metres of [1.5, 3, 6, 12]) {
    // torso = 1.25 s px; frame long side spans ~1.274 m per metre of distance
    const torsoPx = (BODY.torsoMetres / (1.274 * metres)) * W;
    const zz = buildZones(person(480, 200, torsoPx / 1.25), W, H);
    const est = estimateMetres(bodySizeRatio(zz, W, H));
    assert.ok(Math.abs(est - metres) / metres < 0.05, `${metres} m → ${est.toFixed(2)} m`);
  }
});

test('badge on the chest belongs to this person, badge elsewhere does not', () => {
  const sq = (x, y) => [{ x, y }, { x: x + 20, y }, { x: x + 20, y: y + 20 }, { x, y: y + 20 }];
  assert.ok(badgeOnPerson(z, sq(470, 200)));
  assert.ok(!badgeOnPerson(z, sq(850, 200)));
});

test('a real person passes the ghost filter, at any size', () => {
  for (const sz of [20, 60, 200]) assert.ok(plausibleBody(person(480, 270, sz), W, H).ok, 'size ' + sz);
});

test('ghost bodies are rejected: unsure points, head below shoulders, giant head, squashed torso', () => {
  const weak = person(480, 220, 120).map((l) => ({ ...l, visibility: 0.6 }));
  assert.equal(plausibleBody(weak, W, H).reason, 'weak');
  const upside = person(480, 220, 120);
  upside[LM.nose] = { ...upside[LM.nose], y: (220 + 0.2 * 120) / H };
  assert.equal(plausibleBody(upside, W, H).reason, 'head');
  const bigHead = person(480, 220, 120);
  bigHead[LM.lEar] = { ...bigHead[LM.lEar], x: (480 + 0.8 * 120) / W };
  bigHead[LM.rEar] = { ...bigHead[LM.rEar], x: (480 - 0.8 * 120) / W };
  assert.equal(plausibleBody(bigHead, W, H).reason, 'head-size');
  const squashed = person(480, 220, 120);
  for (const i of [LM.lHip, LM.rHip]) squashed[i] = { ...squashed[i], y: (220 - 0.4 * 120) / H };
  assert.equal(plausibleBody(squashed, W, H).reason, 'torso');
});

console.log('outfit matching');

const RED = [200, 30, 35], BLUE = [40, 60, 150], WHITE = [235, 235, 230], BLACK = [25, 25, 28], GREEN = [40, 150, 60];
const sigOf = (shirt, trousers, opts) => signatureFromImage(z, paint(z, shirt, trousers, opts), 1, 1);
const scanned = (shirt, trousers) => averageSignatures([1, 2, 3].map((seed) => sigOf(shirt, trousers, { noise: 10, seed })));
const players = [
  { pid: 'red-blue', signature: scanned(RED, BLUE) },
  { pid: 'white-black', signature: scanned(WHITE, BLACK) },
  { pid: 'red-black', signature: scanned(RED, BLACK) },
  { pid: 'green-blue', signature: scanned(GREEN, BLUE) },
];

test('each player is recognised from a new frame', () => {
  for (const [shirt, trousers, pid] of [[RED, BLUE, 'red-blue'], [WHITE, BLACK, 'white-black'], [RED, BLACK, 'red-black'], [GREEN, BLUE, 'green-blue']]) {
    const res = identify(sigOf(shirt, trousers, { noise: 14, seed: 9 }), players);
    assert.equal(res.pid, pid, `${pid}: got ${res.pid} score ${res.score.toFixed(2)} margin ${res.margin.toFixed(2)}`);
  }
});

test('still recognised in shade (30% darker) and bright sun (15% brighter)', () => {
  for (const light of [0.7, 1.15]) {
    for (const [shirt, trousers, pid] of [[RED, BLUE, 'red-blue'], [WHITE, BLACK, 'white-black'], [GREEN, BLUE, 'green-blue']]) {
      const res = identify(sigOf(shirt, trousers, { light, noise: 10, seed: 4 }), players);
      assert.equal(res.pid, pid, `light ${light} ${pid}: got ${res.pid} score ${res.score.toFixed(2)} margin ${res.margin.toFixed(2)}`);
    }
  }
});

test('two players in identical outfits → unidentified, never a guess', () => {
  const twins = [{ pid: 'a', signature: scanned(RED, BLUE) }, { pid: 'b', signature: scanned(RED, BLUE) }];
  const res = identify(sigOf(RED, BLUE, { noise: 10, seed: 5 }), twins);
  assert.equal(res.pid, null);
});

test('a stranger in different clothes is not matched to any player', () => {
  const YELLOW = [230, 200, 40], BROWN = [110, 70, 40];
  const res = identify(sigOf(YELLOW, BROWN, { noise: 10, seed: 6 }), players);
  assert.equal(res.pid, null, `got ${res.pid} score ${res.score.toFixed(2)}`);
});

test('a player not scanned yet could be anyone → nobody is named (found in a 3-player browser test)', () => {
  // Bob (white shirt) wasn't scanned; Carol's scan is a dark outfit. Aiming at
  // Bob must not hit Carol just because she's the only scanned candidate.
  const cands = [{ pid: 'carol', signature: scanned(BLACK, BLACK) }, { pid: 'bob', signature: null }];
  const res = identify(sigOf(WHITE, [200, 200, 195], { noise: 10, seed: 7 }), cands);
  assert.equal(res.pid, null);
  assert.deepEqual(res.unscanned, ['bob']);
  // even a perfect match to Carol waits until Bob is scanned
  assert.equal(identify(sigOf(BLACK, BLACK, { noise: 10, seed: 8 }), cands).pid, null);
});

test('similarity is 1 for the same outfit and low for opposites', () => {
  assert.ok(similarity(players[0].signature, players[0].signature) > 0.99);
  assert.ok(similarity(players[1].signature, players[3].signature) < 0.3);
});

console.log('team shirt colours');

test('red and blue shirts are read as teams, in shade and sun', () => {
  const reds = [RED, [150, 20, 30], [220, 50, 40], [120, 15, 35]];      // red, dark red, tomato, maroon
  const blues = [BLUE, [30, 80, 210], [25, 35, 80], [90, 140, 200]];   // blue, royal, navy, denim
  for (const light of [0.55, 1, 1.15]) {
    for (const c of reds) assert.equal(teamFromShirt(sigOf(c, BLACK, { light, noise: 10, seed: 3 })), 'red', `red ${c} light ${light}`);
    for (const c of blues) assert.equal(teamFromShirt(sigOf(c, BLACK, { light, noise: 10, seed: 3 })), 'blue', `blue ${c} light ${light}`);
  }
});

test('white, black, green, yellow shirts are no team', () => {
  for (const c of [WHITE, BLACK, GREEN, [230, 200, 40], [128, 128, 128]]) assert.equal(teamFromShirt(sigOf(c, BLUE, { noise: 10, seed: 3 })), null, String(c));
});

console.log(`\n${passed} body tests passed\n`);

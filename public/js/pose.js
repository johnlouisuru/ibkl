// Body tracking with MediaPipe Pose Landmarker (runs fully on the phone).
// Loaded only when a room uses Body mode, since the model is ~6 MB.
//
// The pose model only finds people who fill a good part of its input, so
// one full-frame scan misses anyone beyond ~3 m. We cycle three views of
// the camera image, all centred on the crosshair (measured on test photos,
// portrait 720×1280 camera, standing adult):
//   full view        → people ~1–2.7 m away
//   75% centre crop  → ~2.7–6 m
//   33% centre crop  → ~6–11 m (up to ~15 m for high-contrast clothing)
// A view that recently found someone gets every other slot, so the person
// you're tracking updates quickly. Results are merged into frame coords.

import { BODY } from './config.js';
import { buildZones, signatureFromImage, plausibleBody } from './body.js';

const VIEWS = [1, 0.75, 0.33];      // fraction of the camera's short side
const MODEL_INPUT = 512;            // crop canvas size handed to the model
const SAMPLE_LONG_SIDE = 512;       // colour sampling resolution
const FRESH_MS = 450;               // how long a view's result stays valid

export class PoseTracker {
  constructor(video) {
    this.video = video;
    this.landmarker = null;
    this.loading = null;
    this.error = null;
    this.delegate = '';
    this.byView = VIEWS.map(() => ({ people: [], at: 0, foundAt: 0 }));
    this.slot = 0;
    this.rr = 0;
    this.people = [];
    this.at = 0;
    this.lastRun = 0;
    this.ms = 0;
    this.fps = 0;
    this.count = 0;
    this.fpsSince = performance.now();
    this.crop = document.createElement('canvas');
    this.crop.width = this.crop.height = MODEL_INPUT;
    this.cropCtx = this.crop.getContext('2d');
    this.sample = document.createElement('canvas');
    this.sampleCtx = this.sample.getContext('2d', { willReadFrequently: true });
  }

  load() {
    if (!this.loading) this.loading = this.create().catch((err) => { this.error = err; this.loading = null; throw err; });
    return this.loading;
  }

  async create() {
    const { FilesetResolver, PoseLandmarker } = await import('/vendor/mediapipe/vision_bundle.mjs');
    const fileset = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
    const options = (delegate) => ({
      baseOptions: { modelAssetPath: '/models/pose_landmarker_lite.task', delegate },
      // IMAGE mode: each call is independent, which suits switching views.
      runningMode: 'IMAGE',
      numPoses: BODY.maxPoses,
      minPoseDetectionConfidence: BODY.detectConfidence,
      minPosePresenceConfidence: BODY.detectConfidence,
    });
    try {
      this.landmarker = await PoseLandmarker.createFromOptions(fileset, options('GPU'));
      this.delegate = 'GPU';
    } catch {
      this.landmarker = await PoseLandmarker.createFromOptions(fileset, options('CPU'));
      this.delegate = 'CPU';
    }
  }

  get ready() { return !!this.landmarker; }

  nextView(now) {
    // Alternate: a view that found someone recently, then the next view in
    // round-robin, so every distance band is still checked regularly.
    const active = this.byView.findIndex((v) => now - v.foundAt < 600);
    this.slot++;
    if (active >= 0 && this.slot % 2 === 0) return active;
    this.rr = (this.rr + 1) % VIEWS.length;
    return this.rr;
  }

  // frameW/H: the coordinate system aiming uses (Vision's full-scan size).
  tick(frameW, frameH) {
    const v = this.video;
    if (!this.landmarker || !v.videoWidth || document.hidden) return false;
    const now = performance.now();
    if (now - this.lastRun < BODY.poseIntervalMs) return false;
    this.lastRun = now;

    const vw = v.videoWidth, vh = v.videoHeight;
    const view = this.nextView(now);
    const side = Math.min(vw, vh) * VIEWS[view];
    const sx = (vw - side) / 2, sy = (vh - side) / 2;

    const t0 = performance.now();
    let result;
    try {
      if (VIEWS[view] === 1) {
        result = this.landmarker.detect(v);
      } else {
        this.cropCtx.drawImage(v, sx, sy, side, side, 0, 0, MODEL_INPUT, MODEL_INPUT);
        result = this.landmarker.detect(this.crop);
      }
    } catch {
      return false;
    }

    // Outfit colours come from a modest-resolution copy of the full frame.
    const k = SAMPLE_LONG_SIDE / Math.max(vw, vh);
    const sw = Math.round(vw * k), sh = Math.round(vh * k);
    if (this.sample.width !== sw || this.sample.height !== sh) { this.sample.width = sw; this.sample.height = sh; }
    this.sampleCtx.drawImage(v, 0, 0, sw, sh);
    const img = this.sampleCtx.getImageData(0, 0, sw, sh);

    const people = [];
    this.rejected = 0;
    for (const lms of result.landmarks || []) {
      // Drop "ghost" bodies found in leaves, patterns etc. (checked in the
      // view's own pixels so proportions are true).
      const pw = VIEWS[view] === 1 ? vw : side, ph = VIEWS[view] === 1 ? vh : side;
      if (!plausibleBody(lms, pw, ph).ok) { this.rejected++; continue; }
      // view-normalised → frame-normalised landmarks
      const norm = VIEWS[view] === 1 ? lms : lms.map((l) => ({
        x: (sx + l.x * side) / vw, y: (sy + l.y * side) / vh, z: l.z, visibility: l.visibility,
      }));
      const zones = buildZones(norm, frameW, frameH);
      if (!zones) continue;
      people.push({ zones, sig: signatureFromImage(zones, img, sw / frameW, sh / frameH), view: VIEWS[view] });
    }
    const slot = this.byView[view];
    slot.people = people;
    slot.at = now;
    if (people.length) slot.foundAt = now;

    this.merge(now);
    this.ms = this.ms * 0.9 + (performance.now() - t0) * 0.1;
    this.count++;
    if (now - this.fpsSince > 1000) {
      this.fps = (this.count * 1000) / (now - this.fpsSince);
      this.count = 0;
      this.fpsSince = now;
    }
    return true;
  }

  // Combine views; the same person seen in two views is kept once
  // (the most zoomed-in view wins: it has the sharpest body points).
  merge(now) {
    const out = [];
    for (let i = VIEWS.length - 1; i >= 0; i--) {
      const v = this.byView[i];
      if (now - v.at > FRESH_MS) continue;
      for (const p of v.people) {
        const c = shoulderMid(p.zones);
        if (out.some((q) => dist(shoulderMid(q.zones), c) < 0.6 * Math.max(p.zones.scale, q.zones.scale))) continue;
        out.push(p);
      }
    }
    this.people = out;
    this.at = now;
  }

  current(maxAgeMs = 300) {
    return performance.now() - this.at <= maxAgeMs ? this.people : [];
  }
}

function shoulderMid(z) {
  const [a, b] = z.torso;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

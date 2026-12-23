// Camera + badge detection loop.
// Frames are downscaled, copied into a buffer and handed to a Web Worker;
// only one frame is in flight at a time so detection never piles up.

import { GAME } from './config.js';

const SCAN_LONG_SIDE = 960; // pixels per scan (long side): sets the CPU cost
const CROP_FRACTION = 0.5;  // long-range crop = middle 50% × 50% of the view

export class Vision {
  constructor(video) {
    this.video = video;
    this.stream = null;
    this.worker = null;
    this.busy = false;
    this.running = false;
    // A large badge's black square needs ~24–32 px to be read:
    //   normal     camera 1280×720, full-view scans        → about 3–4 m
    //   long range camera 1920×1080, + centre-crop scans   → about 6–7 m at the crosshair
    this.longRange = false;
    this.minIntervalMs = 40; // cap detection at ~25 fps to save battery
    this.lastSent = 0;
    this.frameId = 0;
    this.frameW = 1;
    this.frameH = 1;
    this.latest = { markers: [], width: 1, height: 1, at: 0 };
    this.fullResult = null;
    this.cropResult = null;
    this.cropSize = '';
    this.detectMs = 0;
    this.fps = 0;
    this.fpsCount = 0;
    this.fpsSince = performance.now();
    const mk = () => {
      const canvas = document.createElement('canvas');
      return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
    };
    this.fullCanvas = mk();
    this.cropCanvas = mk();
    this.spares = new Map(); // recycled ArrayBuffers by size
  }

  async startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(location.protocol === 'http:' && location.hostname !== 'localhost'
        ? 'Camera needs HTTPS. Open the https:// address shown by the server.'
        : 'This browser cannot open the camera.');
    }
    const { width, height } = this.cameraSize();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: width },
        height: { ideal: height },
        frameRate: { ideal: 30 },
      },
    });
    this.video.srcObject = this.stream;
    this.video.setAttribute('playsinline', '');
    this.video.muted = true;
    await this.video.play();
  }

  startDetection(onResult) {
    this.onResult = onResult;
    this.worker = new Worker('/js/detect-worker.js');
    this.worker.onmessage = (e) => this.onWorker(e.data);
    this.worker.postMessage({ type: 'init', dictionary: GAME.markerDictionary, maxHamming: GAME.markerMaxHamming });
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      this.pump();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // Two kinds of scan, both about 960×540 pixels so they cost the same:
  //   full  – the whole camera view, downscaled (finds everyone on screen)
  //   crop  – only the middle of the view at full camera resolution, so a
  //           far-away badge under the crosshair has ~2× the pixels.
  // Long-range mode alternates full and crop scans. All results are mapped
  // into "full scan" coordinates so aiming code doesn't care which it was.
  pump() {
    const v = this.video;
    if (this.busy || !v.videoWidth || document.hidden) return;
    const now = performance.now();
    if (now - this.lastSent < this.minIntervalMs) return;

    const vw = v.videoWidth, vh = v.videoHeight;
    const k = Math.min(1, SCAN_LONG_SIDE / Math.max(vw, vh)); // video → full-scan scale
    this.frameW = Math.round(vw * k);
    this.frameH = Math.round(vh * k);

    const crop = this.longRange && this.frameId % 2 === 1;
    let sx = 0, sy = 0, sw = vw, sh = vh, s = k;
    if (crop) {
      sw = Math.round(vw * CROP_FRACTION);
      sh = Math.round(vh * CROP_FRACTION);
      sx = Math.round((vw - sw) / 2);
      sy = Math.round((vh - sh) / 2);
      s = Math.min(1, SCAN_LONG_SIDE / Math.max(sw, sh));     // native res unless huge
    }
    const w = Math.round(sw * s), h = Math.round(sh * s);
    const c = crop ? this.cropCanvas : this.fullCanvas;
    if (c.canvas.width !== w || c.canvas.height !== h) {
      c.canvas.width = w;
      c.canvas.height = h;
    }
    c.ctx.drawImage(v, sx, sy, sw, sh, 0, 0, w, h);
    const img = c.ctx.getImageData(0, 0, w, h);
    let buffer = img.data.buffer;
    const spare = this.spares.get(buffer.byteLength);
    if (spare) {
      new Uint8ClampedArray(spare).set(img.data);
      buffer = spare;
      this.spares.delete(buffer.byteLength);
    }
    // scan pixel (x, y) → full-scan coords
    this.pending = { crop, ox: sx * k, oy: sy * k, scale: k / s, w, h };
    this.busy = true;
    this.lastSent = now;
    this.worker.postMessage({ type: 'frame', id: ++this.frameId, width: w, height: h, buffer }, [buffer]);
  }

  onWorker(m) {
    if (m.type !== 'result') return;
    this.busy = false;
    this.spares.set(m.buffer.byteLength, m.buffer);
    this.detectMs = this.detectMs * 0.9 + m.ms * 0.1;
    this.fpsCount++;
    const now = performance.now();
    if (now - this.fpsSince > 1000) {
      this.fps = (this.fpsCount * 1000) / (now - this.fpsSince);
      this.fpsCount = 0;
      this.fpsSince = now;
    }
    const p = this.pending;
    const markers = m.markers.map((mk) => ({
      id: mk.id,
      corners: mk.corners.map((q) => ({ x: p.ox + q.x * p.scale, y: p.oy + q.y * p.scale })),
    }));
    if (p.crop) { this.cropResult = { markers, at: now }; this.cropSize = `${p.w}x${p.h}`; }
    else this.fullResult = { markers, at: now };
    this.latest = { ...this.current(250), at: now };
    this.onResult?.(this.latest);
  }

  // Badges seen in the last `maxAgeMs` (fast movement makes old ones wrong),
  // in full-scan coordinates. A badge found by the sharper crop scan wins.
  current(maxAgeMs = 250) {
    const now = performance.now();
    const fresh = (r) => (r && now - r.at <= maxAgeMs ? r.markers : []);
    const crop = this.longRange ? fresh(this.cropResult) : [];
    const ids = new Set(crop.map((mk) => mk.id));
    const markers = [...crop, ...fresh(this.fullResult).filter((mk) => !ids.has(mk.id))];
    return { markers, width: this.frameW, height: this.frameH, at: this.latest.at };
  }

  cameraSize() {
    return this.longRange ? { width: 1920, height: 1080 } : { width: 1280, height: 720 };
  }

  // Can be switched mid-game: the running camera is asked for the new size.
  async setLongRange(on) {
    this.longRange = !!on;
    const track = this.stream?.getVideoTracks()[0];
    if (!track) return;
    const { width, height } = this.cameraSize();
    try {
      await track.applyConstraints({ width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: 30 } });
    } catch { /* camera can't do it; keep the current size */ }
  }

  stop() {
    this.running = false;
    this.worker?.terminate();
    this.stream?.getTracks().forEach((t) => t.stop());
  }
}

// Web Worker: finds player badges (ArUco markers) in camera frames.
// Runs off the main thread so the HUD and controls stay at 60 fps.

/* global AR, CV, createBadgeDetector */
importScripts('/vendor/aruco/cv.js', '/vendor/aruco/aruco.js', '/js/badge-detector.js');

let detector = null;

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    detector = createBadgeDetector(AR, CV, { dictionary: m.dictionary, maxHamming: m.maxHamming });
    self.postMessage({ type: 'ready' });
    return;
  }
  if (m.type === 'frame' && detector) {
    const t0 = performance.now();
    const image = { width: m.width, height: m.height, data: new Uint8ClampedArray(m.buffer) };
    let markers = [];
    try {
      markers = detector.detect(image).map((mk) => ({
        id: mk.id,
        corners: mk.corners.map((c) => ({ x: c.x, y: c.y })),
      }));
    } catch (err) {
      // A bad frame should never kill the detection loop.
    }
    self.postMessage(
      { type: 'result', id: m.id, width: m.width, height: m.height, markers, ms: performance.now() - t0, buffer: m.buffer },
      [m.buffer],
    );
  }
};

// "Point the camera at the ground to reload."
//
// With the back camera facing the ground the phone lies roughly flat, screen
// up: deviceorientation beta ≈ 0 and gamma ≈ 0 whether held portrait or
// landscape. Holding that pose for HOLD_MS triggers a reload; the phone must
// then be raised again before another reload can trigger, so a single dip
// can never fire twice.

const DOWN_DEG = 30;   // within this many degrees of flat = facing down
const UP_DEG = 50;     // tilted at least this far = raised again
const HOLD_MS = 350;

export class TiltReload {
  constructor({ onReload, onDownChange }) {
    this.onReload = onReload;
    this.onDownChange = onDownChange || (() => {});
    this.available = false;
    this.down = false;
    this.downSince = 0;
    this.armed = true;
    this.handler = (e) => this.onOrientation(e);
  }

  // Must be called from a user gesture (iOS asks for permission).
  async enable() {
    if (typeof DeviceOrientationEvent === 'undefined') return false;
    try {
      if (typeof DeviceOrientationEvent.requestPermission === 'function') {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== 'granted') return false;
      }
    } catch {
      return false;
    }
    window.addEventListener('deviceorientation', this.handler);
    return true;
  }

  onOrientation(e) {
    if (e.beta == null || e.gamma == null) return;
    this.available = true;
    const tilt = Math.max(Math.abs(e.beta), Math.abs(e.gamma));
    const now = performance.now();

    if (tilt < DOWN_DEG) {
      if (!this.down) {
        this.down = true;
        this.downSince = now;
        this.onDownChange(true);
      } else if (this.armed && now - this.downSince >= HOLD_MS) {
        this.armed = false;
        this.onReload();
      }
    } else if (tilt > UP_DEG) {
      if (this.down) this.onDownChange(false);
      this.down = false;
      this.armed = true;
    }
  }
}

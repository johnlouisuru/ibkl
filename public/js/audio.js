// Synthesised sound effects (no audio files to download) + haptics.
// The AudioContext must be created/resumed from a user gesture (Join tap).

let ctx = null;
let master = null;
let noiseBuf = null;

export function unlockAudio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.7;
    master.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume();
}

function tone({ type = 'square', from, to, dur, vol = 0.3, delay = 0 }) {
  if (!ctx) return;
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(from, t);
  o.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.02);
}

function noise({ dur, vol = 0.3, freq = 2000, q = 1, delay = 0, type = 'bandpass' }) {
  if (!ctx) return;
  const t = ctx.currentTime + delay;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t);
  src.stop(t + dur + 0.02);
}

export function vibrate(pattern) {
  if (navigator.vibrate) navigator.vibrate(pattern);
}

export const sfx = {
  fire(weaponId) {
    if (weaponId === 'rifle') {
      tone({ type: 'sawtooth', from: 1400, to: 300, dur: 0.07, vol: 0.18 });
      noise({ dur: 0.05, vol: 0.15, freq: 3000 });
      vibrate(15);
    } else if (weaponId === 'shotgun') {
      noise({ dur: 0.35, vol: 0.5, freq: 600, type: 'lowpass' });
      tone({ type: 'square', from: 300, to: 60, dur: 0.25, vol: 0.25 });
      vibrate(60);
    } else {
      tone({ type: 'square', from: 950, to: 140, dur: 0.14, vol: 0.22 });
      noise({ dur: 0.06, vol: 0.2, freq: 2500 });
      vibrate(25);
    }
  },
  empty() {
    noise({ dur: 0.03, vol: 0.25, freq: 4000, q: 4 });
    vibrate(8);
  },
  hit() {
    tone({ type: 'sine', from: 1800, to: 1700, dur: 0.08, vol: 0.25 });
  },
  kill() {
    tone({ type: 'sine', from: 880, to: 880, dur: 0.12, vol: 0.25 });
    tone({ type: 'sine', from: 1320, to: 1320, dur: 0.22, vol: 0.25, delay: 0.1 });
    vibrate([30, 40, 30]);
  },
  hurt() {
    tone({ type: 'sine', from: 160, to: 50, dur: 0.25, vol: 0.5 });
    noise({ dur: 0.15, vol: 0.25, freq: 300, type: 'lowpass' });
    vibrate(120);
  },
  death() {
    tone({ type: 'sawtooth', from: 400, to: 40, dur: 0.9, vol: 0.3 });
    vibrate([200, 80, 300]);
  },
  reloadStart() {
    noise({ dur: 0.04, vol: 0.35, freq: 1800, q: 6 });
    noise({ dur: 0.05, vol: 0.3, freq: 1200, q: 6, delay: 0.12 });
    vibrate(20);
  },
  reloadDone() {
    noise({ dur: 0.05, vol: 0.4, freq: 2200, q: 8 });
    tone({ type: 'square', from: 600, to: 900, dur: 0.06, vol: 0.12, delay: 0.04 });
    vibrate([15, 40, 15]);
  },
  swap() {
    noise({ dur: 0.06, vol: 0.25, freq: 900, q: 3 });
  },
  shielded() {
    tone({ type: 'triangle', from: 500, to: 500, dur: 0.1, vol: 0.2 });
  },
  start() {
    [0, 0.25, 0.5].forEach((d) => tone({ type: 'square', from: 660, to: 660, dur: 0.12, vol: 0.15, delay: d }));
    tone({ type: 'square', from: 990, to: 990, dur: 0.35, vol: 0.18, delay: 0.75 });
  },
};

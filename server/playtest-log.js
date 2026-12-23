// Playtest log: one JSON object per line in logs/playtest-YYYY-MM-DD.jsonl.
// Holds game events and aiming diagnostics only: no camera images, no
// locations. Summarise with `npm run report`.

import fs from 'node:fs';
import path from 'node:path';

export function createLogger(dir) {
  fs.mkdirSync(dir, { recursive: true });
  let stream = null;
  let day = '';
  return (event) => {
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (today !== day) {
      stream?.end();
      day = today;
      stream = fs.createWriteStream(path.join(dir, `playtest-${day}.jsonl`), { flags: 'a' });
    }
    stream.write(JSON.stringify({ ts: d.getTime(), ...event }) + '\n');
  };
}

// Phones send diagnostics; keep only known fields with sane types.
const NUM_FIELDS = ['fps', 'detectMs', 'age', 'seen', 'near', 'camW', 'camH', 'scanW', 'scanH', 'rtt',
  'poseFps', 'poseMs', 'people', 'score', 'margin'];
const BOOL_FIELDS = ['longRange', 'tilt', 'locked', 'bodyAim', 'unidentified', 'friendly'];
const ENUM_FIELDS = { delegate: ['GPU', 'CPU'], aimZone: ['head', 'body', 'limb'] };

export function cleanDiag(d) {
  if (!d || typeof d !== 'object') return undefined;
  const out = {};
  for (const k of NUM_FIELDS) {
    const v = Number(d[k]);
    if (d[k] != null && Number.isFinite(v)) out[k] = Math.round(v * 1000) / 1000;
  }
  for (const k of BOOL_FIELDS) if (typeof d[k] === 'boolean') out[k] = d[k];
  for (const [k, allowed] of Object.entries(ENUM_FIELDS)) if (allowed.includes(d[k])) out[k] = d[k];
  if (typeof d.ua === 'string') out.ua = d.ua.slice(0, 160);
  return out;
}

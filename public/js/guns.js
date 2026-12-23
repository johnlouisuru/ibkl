// First-person blaster art, drawn from behind so the barrel points at the
// crosshair. Deliberately toy-like sci-fi shapes, not real firearms.

const metal = (id) => `
  <linearGradient id="m-${id}" x1="0" x2="1">
    <stop offset="0" stop-color="#1b2230"/><stop offset=".5" stop-color="#3a4558"/><stop offset="1" stop-color="#151b26"/>
  </linearGradient>`;

const glow = (id, c) => `
  <filter id="g-${id}" x="-50%" y="-50%" width="200%" height="200%">
    <feGaussianBlur stdDeviation="3" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
  <linearGradient id="e-${id}" x1="0" y1="1" x2="0" y2="0">
    <stop offset="0" stop-color="${c}" stop-opacity=".2"/><stop offset="1" stop-color="${c}"/>
  </linearGradient>`;

export const GUN_SVG = {
  pistol: `
<svg viewBox="0 0 200 230" xmlns="http://www.w3.org/2000/svg">
  <defs>${metal('p')}${glow('p', '#3ef0ff')}</defs>
  <path d="M58 230 L72 120 L128 120 L142 230 Z" fill="#141a24"/>
  <path d="M70 140 L80 40 L120 40 L130 140 Z" fill="url(#m-p)" stroke="#0a0e15" stroke-width="3"/>
  <rect x="88" y="14" width="24" height="34" rx="4" fill="#232b3a" stroke="#0a0e15" stroke-width="3"/>
  <rect x="94" y="6" width="12" height="12" rx="2" fill="#0a0e15"/>
  <rect x="96" y="50" width="8" height="80" rx="4" fill="url(#e-p)" filter="url(#g-p)"/>
  <circle cx="100" cy="8" r="4" fill="#3ef0ff" filter="url(#g-p)"/>
  <path d="M80 58 L74 64 M120 58 L126 64" stroke="#3ef0ff" stroke-width="3" opacity=".7"/>
</svg>`,

  rifle: `
<svg viewBox="0 0 200 230" xmlns="http://www.w3.org/2000/svg">
  <defs>${metal('r')}${glow('r', '#b46bff')}</defs>
  <path d="M50 230 L66 130 L134 130 L150 230 Z" fill="#141a24"/>
  <path d="M60 160 L74 30 L126 30 L140 160 Z" fill="url(#m-r)" stroke="#0a0e15" stroke-width="3"/>
  <rect x="64" y="70" width="10" height="70" rx="3" fill="#232b3a"/>
  <rect x="126" y="70" width="10" height="70" rx="3" fill="#232b3a"/>
  <rect x="86" y="2" width="28" height="36" rx="5" fill="#232b3a" stroke="#0a0e15" stroke-width="3"/>
  <rect x="80" y="44" width="40" height="16" rx="3" fill="#0d121b" stroke="#b46bff" stroke-width="2"/>
  <rect x="92" y="66" width="6" height="86" rx="3" fill="url(#e-r)" filter="url(#g-r)"/>
  <rect x="102" y="66" width="6" height="86" rx="3" fill="url(#e-r)" filter="url(#g-r)"/>
  <circle cx="100" cy="6" r="5" fill="#b46bff" filter="url(#g-r)"/>
</svg>`,

  shotgun: `
<svg viewBox="0 0 200 230" xmlns="http://www.w3.org/2000/svg">
  <defs>${metal('s')}${glow('s', '#ff9d2e')}</defs>
  <path d="M44 230 L62 130 L138 130 L156 230 Z" fill="#141a24"/>
  <path d="M48 160 L62 46 L138 46 L152 160 Z" fill="url(#m-s)" stroke="#0a0e15" stroke-width="3"/>
  <rect x="64" y="10" width="34" height="46" rx="8" fill="#232b3a" stroke="#0a0e15" stroke-width="3"/>
  <rect x="102" y="10" width="34" height="46" rx="8" fill="#232b3a" stroke="#0a0e15" stroke-width="3"/>
  <circle cx="81" cy="16" r="9" fill="#0a0e15"/><circle cx="119" cy="16" r="9" fill="#0a0e15"/>
  <circle cx="81" cy="16" r="4" fill="#ff9d2e" filter="url(#g-s)"/><circle cx="119" cy="16" r="4" fill="#ff9d2e" filter="url(#g-s)"/>
  <rect x="70" y="80" width="60" height="10" rx="5" fill="url(#e-s)" filter="url(#g-s)"/>
  <rect x="70" y="100" width="60" height="10" rx="5" fill="url(#e-s)" filter="url(#g-s)" opacity=".7"/>
  <rect x="70" y="120" width="60" height="10" rx="5" fill="url(#e-s)" filter="url(#g-s)" opacity=".45"/>
</svg>`,
};

export const GUN_COLOR = { pistol: '#3ef0ff', rifle: '#b46bff', shotgun: '#ff9d2e' };

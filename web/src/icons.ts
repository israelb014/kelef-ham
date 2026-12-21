// Hand-written inline SVG icons (no icon CDN, no emoji in the UI).
const svg = (body: string, vb = '0 0 24 24', cls = '') => `<svg viewBox="${vb}" ${cls ? `class="${cls}"` : ''} aria-hidden="true" focusable="false">${body}</svg>`;
const stroke = (d: string) => svg(`<g fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${d}</g>`);

export const SUIT_PATHS = [
  // spade
  'M12 2.5c3.2 3.6 8 6.6 8 10.6 0 2.4-1.8 4.1-4 4.1-1.3 0-2.4-.6-3.1-1.5.2 2 .9 3.6 2.2 5.3H8.9c1.3-1.7 2-3.3 2.2-5.3-.7.9-1.8 1.5-3.1 1.5-2.2 0-4-1.7-4-4.1 0-4 4.8-7 8-10.6z',
  // heart
  'M12 21s-8.5-5.3-8.5-11.2C3.5 6.9 5.6 4.8 8.2 4.8c1.6 0 3 .8 3.8 2.1.8-1.3 2.2-2.1 3.8-2.1 2.6 0 4.7 2.1 4.7 5 0 5.9-8.5 11.2-8.5 11.2z',
  // diamond
  'M12 2.2 19.3 12 12 21.8 4.7 12z',
  // club
  'M12 2.8a4.1 4.1 0 0 1 3.6 6.1 4.1 4.1 0 1 1-2.5 6.9c.2 1.9.9 3.5 2.2 5.2H8.7c1.3-1.7 2-3.3 2.2-5.2a4.1 4.1 0 1 1-2.5-6.9A4.1 4.1 0 0 1 12 2.8z',
];
export const suitIcon = (s: number, cls = '') => svg(`<path fill="currentColor" d="${SUIT_PATHS[s]}"/>`, '0 0 24 24', cls);
export const isRed = (s: number) => s === 1 || s === 2;

export const ICONS = {
  logo: svg(`<defs><radialGradient id="lg" cx="50%" cy="70%" r="60%"><stop offset="0" stop-color="#ffb547"/><stop offset="1" stop-color="#ff5a1f"/></radialGradient></defs><rect x="5" y="3" width="17" height="24" rx="3.5" fill="#fff6ec" transform="rotate(-10 13 15)"/><rect x="9" y="4" width="17" height="24" rx="3.5" fill="url(#lg)" transform="rotate(8 17 16)"/><path fill="#fff6ec" d="M18 9.5c2.4 2.6 4.6 4.6 4.6 7.2a4 4 0 0 1-4.6 4 4 4 0 0 1-4.6-4c0-1.6.9-2.8 1.9-3.8.1 1.2.7 2 1.6 2.2-.4-2 .1-3.9 1.1-5.6z"/>`, '0 0 30 30'),
  home: stroke('<path d="M3.5 11 12 4l8.5 7"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/>'),
  engine: stroke('<path d="M4 17a8 8 0 1 1 16 0"/><path d="m12 17 4-5"/><circle cx="12" cy="17" r="1.2"/><path d="M6.5 11.5 7.6 12.4M12 7v1.4M17.5 11.5l-1.1.9"/>'),
  stats: stroke('<path d="M4 20h16"/><rect x="5.5" y="11" width="3" height="6.5" rx="1"/><rect x="10.5" y="6" width="3" height="11.5" rx="1"/><rect x="15.5" y="13" width="3" height="4.5" rx="1"/>'),
  generator: stroke('<rect x="4" y="5" width="10" height="14" rx="2" transform="rotate(-8 9 12)"/><path d="M17 4.5v4M15 6.5h4M19 13v3M17.5 14.5h3"/>'),
  tickets: stroke('<path d="M4 8a2 2 0 0 0 2-2h12a2 2 0 0 0 2 2v8a2 2 0 0 0-2 2H6a2 2 0 0 0-2-2z"/><path d="M14 6v12" stroke-dasharray="2 2"/>'),
  money: stroke('<ellipse cx="12" cy="7" rx="7" ry="3"/><path d="M5 7v5c0 1.7 3.1 3 7 3s7-1.3 7-3V7"/><path d="M5 12v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5"/>'),
  sim: stroke('<path d="M4 4v16h16"/><path d="m7 15 3.5-4 3 2.5L19 7"/>'),
  key: stroke('<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8M16 7l2 2M14 9l1.5 1.5"/>'),
  check: stroke('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  x: stroke('<path d="M6 6l12 12M18 6 6 18"/>'),
  trash: stroke('<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/>'),
  download: stroke('<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>'),
  shuffle: stroke('<path d="M4 7h3.5c4 0 5 10 9 10H20M17 14l3 3-3 3M4 17h3.5c1.5 0 2.5-1.4 3.4-3M17 4l3 3-3 3M13.5 10c.9-1.6 1.9-3 3.4-3H20"/>'),
  flame: stroke('<path d="M12 3c3 3.5 6 6 6 10a6 6 0 0 1-12 0c0-2.3 1.2-4 2.6-5.4.1 1.7 1 2.8 2.2 3.1-.5-2.7.2-5.2 1.2-7.7z"/>'),
  alert: stroke('<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.5M12 17.2v.1"/>'),
  shield: stroke('<path d="M12 3.5 5 6v5.5c0 4.4 3 7.8 7 9 4-1.2 7-4.6 7-9V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>'),
  ghost: stroke('<path d="M6 20.2V11a6 6 0 0 1 12 0v9.2l-2-1.6-2 1.6-2-1.6-2 1.6-2-1.6z"/><path d="M10 10.5v1.2M14 10.5v1.2"/>'),
  plus: stroke('<path d="M12 5v14M5 12h14"/>'),
};

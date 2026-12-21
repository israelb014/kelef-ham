// Static archive: one compact JSON file per year + manifest.json, served by Cloudflare Pages (compressed by Pages).
// D1 holds only draws newer than the manifest. The apps and the Worker read both and merge.
import type { ParsedDraw } from './parse';

export const ARCHIVE_VERSION = 1;

/** One year: draws in chronological order. cards = 4 chars per draw ('0'..'7' = 7..A, order ♠♥♦♣). */
export interface YearFile {
  v: number;
  year: number;
  n: number;
  nos: number[];          // official draw numbers (restart every year until 1998)
  days: string;           // "YYYY-MM-DD:count;..." in order
  times: (string | null)[];
  cards: string;
}
export interface Manifest {
  v: number;
  generatedAt: string;
  total: number;
  firstDate: string;
  lastDate: string;
  lastNo: number;
  tail: ParsedDraw[];     // the last 12 draws, newest first (for the home screen when D1 is empty)
  years: { year: number; file: string; n: number; firstNo: number; lastNo: number; firstDate: string; lastDate: string }[];
}

/** Chronological order: by date, then by number inside the day. */
export const chrono = (a: ParsedDraw, b: ParsedDraw) => a.date.localeCompare(b.date) || a.no - b.no;

export function buildYearFile(year: number, draws: ParsedDraw[]): YearFile {
  const days: string[] = [];
  let last = '', count = 0;
  for (const d of draws) {
    if (d.date !== last) { if (last) days.push(`${last}:${count}`); last = d.date; count = 0; }
    count++;
  }
  if (last) days.push(`${last}:${count}`);
  return { v: ARCHIVE_VERSION, year, n: draws.length, nos: draws.map((d) => d.no), days: days.join(';'), times: draws.map((d) => d.time), cards: draws.map((d) => d.cards.join('')).join('') };
}

export function yearFileDraws(f: YearFile): ParsedDraw[] {
  const out: ParsedDraw[] = [];
  let i = 0;
  for (const part of f.days.split(';')) {
    if (!part) continue;
    const [date, cnt] = part.split(':');
    for (let j = 0; j < Number(cnt); j++, i++) {
      out.push({ no: f.nos[i], date, time: f.times[i] ?? null, cards: [0, 1, 2, 3].map((k) => f.cards.charCodeAt(i * 4 + k) - 48) });
    }
  }
  return out;
}

/** Full archive files from a list of draws (any order). */
export function buildArchive(all: ParsedDraw[], now = new Date().toISOString()): { manifest: Manifest; files: YearFile[] } {
  const draws = [...all].sort(chrono);
  const byYear = new Map<number, ParsedDraw[]>();
  for (const d of draws) { const y = Number(d.date.slice(0, 4)); (byYear.get(y) ?? byYear.set(y, []).get(y)!).push(d); }
  const files = [...byYear.entries()].sort((a, b) => a[0] - b[0]).map(([y, ds]) => buildYearFile(y, ds));
  const last = draws.at(-1)!;
  return {
    files,
    manifest: {
      v: ARCHIVE_VERSION, generatedAt: now, total: draws.length, firstDate: draws[0].date, lastDate: last.date, lastNo: last.no,
      tail: draws.slice(-12).reverse(),
      years: files.map((f) => ({ year: f.year, file: `${f.year}.json`, n: f.n, firstNo: f.nos[0], lastNo: f.nos.at(-1)!, firstDate: f.days.slice(0, 10), lastDate: f.days.split(';').at(-1)!.slice(0, 10) })),
    },
  };
}

/** Monthly roll: adds newer draws (no > manifest.lastNo) to the year files. Returns only the files that changed. */
export function rollInto(manifest: Manifest, files: Map<number, YearFile>, newer: ParsedDraw[], now = new Date().toISOString()) {
  const add = newer.filter((d) => d.no > manifest.lastNo).sort(chrono);
  if (!add.length) return { manifest, changed: [] as YearFile[], added: 0 };
  const changed = new Map<number, YearFile>();
  const all: ParsedDraw[] = [];
  for (const y of manifest.years) {
    const f = files.get(y.year);
    if (!f) throw new Error(`missing year file ${y.year}`);
    all.push(...yearFileDraws(f));
  }
  all.push(...add);
  const rebuilt = buildArchive(all, now);
  const touched = new Set(add.map((d) => Number(d.date.slice(0, 4))));
  for (const f of rebuilt.files) if (touched.has(f.year)) changed.set(f.year, f);
  return { manifest: rebuilt.manifest, changed: [...changed.values()], added: add.length };
}

export interface Archive {
  n: number;
  cards: Uint8Array;        // 4 per draw
  dayOfDraw: Uint32Array;   // index into days
  days: string[];           // YYYY-MM-DD
  monthOfDay: Uint32Array;  // running month index
  lastNo: number;
}

/** Year files (+ newer draws from D1) → typed arrays for statistics, fairness and the simulator. */
export function decodeArchive(files: YearFile[], recent: ParsedDraw[] = []): Archive {
  files = [...files].sort((a, b) => a.year - b.year);
  const lastStatic = files.length ? files.at(-1)!.nos.at(-1)! : 0;
  const extra = recent.filter((d) => d.no > lastStatic).sort(chrono);
  const n = files.reduce((s, f) => s + f.n, 0) + extra.length;
  const cards = new Uint8Array(n * 4), dayOfDraw = new Uint32Array(n);
  const days: string[] = [];
  const enc = new TextEncoder();
  let i = 0;
  const pushDay = (date: string, cnt: number) => {
    if (days.at(-1) !== date) days.push(date);
    for (let j = 0; j < cnt; j++) dayOfDraw[i + j] = days.length - 1;
    i += cnt;
  };
  for (const f of files) {
    const bytes = enc.encode(f.cards);
    for (let k = 0; k < bytes.length; k++) bytes[k] -= 48;
    cards.set(bytes, i * 4);
    for (const part of f.days.split(';')) { if (!part) continue; const [date, cnt] = part.split(':'); pushDay(date, Number(cnt)); }
  }
  for (const d of extra) { cards.set(d.cards, i * 4); pushDay(d.date, 1); }
  const monthOfDay = new Uint32Array(days.length);
  let m = -1, last = '';
  days.forEach((d, k) => { const mo = d.slice(0, 7); if (mo !== last) { m++; last = mo; } monthOfDay[k] = m; });
  return { n, cards, dayOfDraw, days, monthOfDay, lastNo: extra.at(-1)?.no ?? lastStatic };
}

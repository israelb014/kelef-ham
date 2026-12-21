// Static Lotto archive (archive/lotto/<year>.json + manifest.json on GitHub Pages), same scheme as Chance.
// One compact array per draw. The manifest also carries the model (volume, sharing, pool means) built from it.
import type { LottoDraw, TierRow } from './lotto-parse';
import { buildModel, lottoBias, isModern, type LottoModel, type LottoBias } from './lotto';

export const LOTTO_ARCHIVE_VERSION = 1;
/** [no, date, time, nums "a.b.c.d.e.f", strong, w1, w1d, first, second, paid, regW, regA, dblW, dblA] */
export type PackedDraw = [number, string, string | null, string, number, number | null, number | null, number | null, number | null, number | null, number[] | null, number[] | null, number[] | null, number[] | null];
export interface LottoYearFile { v: number; year: number; n: number; draws: PackedDraw[] }
export interface LottoManifest {
  v: number; generatedAt: string; total: number; detailed: number;
  firstDate: string; lastDate: string; lastNo: number;
  tail: LottoDraw[];               // newest first, 6 draws
  years: { year: number; file: string; n: number; firstNo: number; lastNo: number }[];
  model: LottoModel;
  bias: LottoBias;                 // fairness tests on today's format (6/37 + strong)
}

export function pack(d: LottoDraw): PackedDraw {
  const w = (r?: TierRow[]) => (r ? r.map((x) => x.w) : null);
  const a = (r?: TierRow[]) => (r ? r.map((x) => x.a) : null);
  return [d.no, d.date, d.time, d.nums.join('.'), d.strong, d.w1 ?? null, d.w1d ?? null, d.first ?? null, d.second ?? null, d.paid ?? null, w(d.reg), a(d.reg), w(d.dbl), a(d.dbl)];
}
export function unpack(p: PackedDraw): LottoDraw {
  const d: LottoDraw = { no: p[0], date: p[1], time: p[2], nums: p[3].split('.').map(Number), strong: p[4] };
  if (p[5] !== null) d.w1 = p[5];
  if (p[6] !== null) d.w1d = p[6];
  if (p[7] !== null) d.first = p[7];
  if (p[8] !== null) d.second = p[8];
  if (p[9] !== null) d.paid = p[9];
  if (p[10] && p[11]) d.reg = p[10].map((w, i) => ({ w, a: p[11]![i] }));
  if (p[12] && p[13]) d.dbl = p[12].map((w, i) => ({ w, a: p[13]![i] }));
  return d;
}

/** Chronological: draw numbers restarted yearly until 1999 (old numbers like 9934 are larger than today's). */
export const byDate = (a: LottoDraw, b: LottoDraw) => a.date.localeCompare(b.date) || a.no - b.no;

export function buildLottoArchive(all: LottoDraw[], now = new Date().toISOString()): { manifest: LottoManifest; files: LottoYearFile[] } {
  const draws = dedupe(all).sort(byDate);
  const years = new Map<number, LottoDraw[]>();
  for (const d of draws) { const y = Number(d.date.slice(0, 4)); (years.get(y) ?? years.set(y, []).get(y)!).push(d); }
  const files = [...years].sort((a, b) => a[0] - b[0]).map(([year, ds]) => ({ v: LOTTO_ARCHIVE_VERSION, year, n: ds.length, draws: ds.map(pack) }));
  return { manifest: manifestFor(draws, files, now), files };
}

function manifestFor(draws: LottoDraw[], files: LottoYearFile[], now: string): LottoManifest {
  const last = draws.at(-1);
  return {
    v: LOTTO_ARCHIVE_VERSION, generatedAt: now, total: draws.length, detailed: draws.filter((d) => d.reg).length,
    firstDate: draws[0]?.date ?? '', lastDate: last?.date ?? '', lastNo: last?.no ?? 0,
    tail: draws.slice(-6).reverse(),
    years: files.map((f) => ({ year: f.year, file: `${f.year}.json`, n: f.n, firstNo: f.draws[0][0], lastNo: f.draws[f.n - 1][0] })),
    model: buildModel(draws),
    bias: lottoBias(draws.filter(isModern)),
  };
}

/** Adds draws newer than the archive (from D1). Rebuilds the model. */
export function rollLottoInto(files: Map<number, LottoYearFile>, newer: LottoDraw[], lastNo: number, now = new Date().toISOString()) {
  const add = dedupe(newer).filter((d) => d.no > lastNo).sort(byDate);
  if (!add.length) return { added: 0, changed: [] as LottoYearFile[], manifest: null as LottoManifest | null };
  const changed = new Map<number, LottoYearFile>();
  for (const d of add) {
    const y = Number(d.date.slice(0, 4));
    const f = changed.get(y) ?? files.get(y) ?? { v: LOTTO_ARCHIVE_VERSION, year: y, n: 0, draws: [] };
    f.draws.push(pack(d)); f.n = f.draws.length;
    changed.set(y, f); files.set(y, f);
  }
  const all = decodeLotto([...files.values()]);
  const sorted = [...files.values()].sort((a, b) => a.year - b.year);
  return { added: add.length, changed: [...changed.values()], manifest: manifestFor(all, sorted, now) };
}

/** All draws, oldest first, archive + recent (D1) without duplicates. */
export function decodeLotto(files: LottoYearFile[], recent: LottoDraw[] = []): LottoDraw[] {
  const out = new Map<number, LottoDraw>();
  for (const f of [...files].sort((a, b) => a.year - b.year)) for (const p of f.draws) out.set(p[0], unpack(p));
  for (const d of recent) out.set(d.no, { ...out.get(d.no), ...d });
  return [...out.values()].sort(byDate);
}

function dedupe(a: LottoDraw[]) { const m = new Map<number, LottoDraw>(); for (const d of a) m.set(d.no, { ...m.get(d.no), ...d }); return [...m.values()]; }

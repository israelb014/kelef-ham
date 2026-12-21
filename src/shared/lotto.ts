// Lotto engine: forms and prices, exact win distributions, EV after tax with an estimate of how many share the
// jackpot, the popularity score and its generator, fairness tests, and the simulator.
// Honesty: every combination has the same chance. Numbers only change how many people you would share with.
import lottoJson from '../../rules-lotto.json';
import { TAX, type Tax } from './rules';
import { chiSquareGof, runsTest, ALPHA } from './stats';
import type { LottoDraw, TierRow } from './lotto-parse';

export type SysType = 's65' | 's8' | 's9' | 's10' | 's11' | 's12' | 'h4' | 'h5' | 'h6' | 'h7';
export type LottoForm = 'regular' | SysType;
export interface LottoRules {
  source: Record<string, string>;
  board: { numbers: number; pick: number; strong: number; modernFrom: string; note: string; modernNote: string };
  tiers: { id: number; he: string; match: number; strong: boolean; kind: 'jackpot' | 'second' | 'pool' }[];
  prizes: { first: { base: number; cap: number }; second: { base: number; step: number }; pool: { capBoost: number }; doubleFactor: number };
  forms: {
    regular: { he: string; tableMin: number; tableMax: number; tableStep: number; price: number };
    double: { he: string; tableMin: number; tableMax: number; tableStep: number; price: number };
    system: { he: string; pricePerCombo: number; doublePricePerCombo: number; types: Record<SysType, { he: string; numbers: number | number[]; strongs: number; combos?: number }> };
  };
  odds: { firstPerTable: number };
  schedule: { byWeekday: Record<string, string>; sometimes: Record<string, string>; salesClose: string; note: string };
  fingerprint: string;
}
export const LOTTO = lottoJson as unknown as LottoRules;
export const N = LOTTO.board.numbers, K = LOTTO.board.pick, S = LOTTO.board.strong;
export const SYS_TYPES = Object.keys(LOTTO.forms.system.types) as SysType[];

/** Draws in today's format (6 of 37 + strong 1–7). */
export const isModern = (d: { date: string }) => d.date >= LOTTO.board.modernFrom;

// ---------- combinatorics ----------
const binomCache = new Map<string, number>();
export function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  const key = `${n},${k}`;
  let v = binomCache.get(key);
  if (v === undefined) { v = 1; for (let i = 1; i <= k; i++) v = (v * (n - k + i)) / i; v = Math.round(v); binomCache.set(key, v); }
  return v;
}
export const TOTAL_COMBOS = binom(N, K) * S; // 16,273,488
/** P(exactly m of my 6 numbers are drawn). */
export const pMatch = (m: number) => (binom(K, m) * binom(N - K, K - m)) / binom(N, K);
/** Tier index 0..7 for (matches, strong hit), or -1. */
export function tierOf(m: number, strong: boolean): number {
  if (m < 3) return -1;
  return (6 - m) * 2 + (strong ? 0 : 1);
}
/** Probability of each tier for one combination. */
export const TIER_P = LOTTO.tiers.map((t) => pMatch(t.match) * (t.strong ? 1 / S : (S - 1) / S));

// ---------- forms ----------
export interface LottoTable { nums: number[]; strong: number[] }
export interface LottoTicket { form: LottoForm; double: boolean; tables: LottoTable[]; draws?: number }

export function sysNumbers(t: SysType): number[] { const n = LOTTO.forms.system.types[t].numbers; return Array.isArray(n) ? n : [n]; }
/** Combinations in one table. */
export function tableCombos(form: LottoForm, tb: LottoTable): number {
  if (form === 'regular') return 1;
  if (form === 's65') return N - 5;
  return binom(tb.nums.length, K) * tb.strong.length;
}
export const ticketCombos = (t: LottoTicket) => t.tables.reduce((s, tb) => s + tableCombos(t.form, tb), 0);
export function ticketCost(t: LottoTicket): number {
  const per = t.double ? LOTTO.forms.double.price : LOTTO.forms.regular.price;
  return ticketCombos(t) * per * (t.draws ?? 1);
}
export function formHe(t: Pick<LottoTicket, 'form' | 'double'>): string {
  const base = t.form === 'regular' ? 'לוטו' : LOTTO.forms.system.types[t.form].he;
  return t.double ? (t.form === 'regular' ? 'דאבל לוטו' : `דאבל ${base}`) : t.form === 'regular' ? 'לוטו רגיל' : base;
}

export function validateLotto(t: LottoTicket): string | null {
  if (!t.tables.length) return 'אין טבלאות';
  const okNums = (a: number[]) => a.every((x) => Number.isInteger(x) && x >= 1 && x <= N) && new Set(a).size === a.length;
  const okStrong = (a: number[]) => a.every((x) => Number.isInteger(x) && x >= 1 && x <= S) && new Set(a).size === a.length;
  if (t.form === 'regular') {
    const f = t.double ? LOTTO.forms.double : LOTTO.forms.regular;
    const n = t.tables.length;
    if (n < f.tableMin || n > f.tableMax || n % f.tableStep) return `${f.he}: ${f.tableMin}–${f.tableMax} טבלאות, במספר זוגי`;
    for (const tb of t.tables) if (tb.nums.length !== K || !okNums(tb.nums) || tb.strong.length !== 1 || !okStrong(tb.strong)) return 'בכל טבלה 6 מספרים שונים (1–37) ומספר חזק אחד (1–7)';
    return null;
  }
  if (t.tables.length !== 1) return 'בטופס שיטתי יש טבלה אחת';
  const tb = t.tables[0], def = LOTTO.forms.system.types[t.form];
  if (!okNums(tb.nums) || !okStrong(tb.strong)) return 'מספרים לא תקינים';
  if (!sysNumbers(t.form).includes(tb.nums.length)) return `${def.he}: ${sysNumbers(t.form).join(' או ')} מספרים`;
  if (tb.strong.length !== def.strongs) return `${def.he}: ${def.strongs} מספרים חזקים`;
  return null;
}

// ---------- outcome of a ticket against a draw ----------
/** How many combinations of the ticket land in each tier (8 counts). */
export function tierCounts(t: LottoTicket, nums: number[], strong: number): number[] {
  const out = new Array(8).fill(0);
  const drawn = new Set(nums);
  for (const tb of t.tables) {
    const k = tb.nums.filter((x) => drawn.has(x)).length;
    const sHit = tb.strong.includes(strong);
    const sMiss = tb.strong.length - (sHit ? 1 : 0);
    const add = (m: number, n: number) => {
      if (n <= 0) return;
      if (sHit) { const i = tierOf(m, true); if (i >= 0) out[i] += n; }
      if (sMiss) { const i = tierOf(m, false); if (i >= 0) out[i] += n * sMiss; }
    };
    if (t.form === 's65') {
      // 5 chosen + each of the other 32 numbers as the sixth
      const otherDrawn = K - k;
      add(k + 1, otherDrawn);
      add(k, N - 5 - otherDrawn);
    } else {
      const n = tb.nums.length;
      for (let m = 3; m <= K; m++) add(m, binom(k, m) * binom(n - k, K - m));
    }
  }
  return out;
}

export function prizeTax(gross: number, tax: Tax = TAX): number {
  if (gross <= tax.exempt) return 0;
  const exemption = gross < tax.noExemptFrom ? tax.exempt - (gross - tax.exempt) : 0;
  let t = tax.rate * (gross - exemption);
  if (gross > tax.surtaxFrom) t += tax.surtaxRate * (gross - tax.surtaxFrom);
  return Math.round(t * 100) / 100;
}

/** Actual prize of a ticket in a drawn draw that has the official prize table. Tax per ticket (per form). */
export function lottoPrize(t: LottoTicket, d: Pick<LottoDraw, 'nums' | 'strong' | 'reg' | 'dbl'>) {
  const counts = tierCounts(t, d.nums, d.strong);
  const rows = (t.double ? d.dbl : d.reg) ?? d.reg?.map((r) => ({ w: r.w, a: r.a * (t.double ? 2 : 1) }));
  let gross = 0;
  const tiers: { tier: number; count: number; amount: number; winners: number }[] = [];
  counts.forEach((c, i) => {
    if (!c) return;
    const row = rows?.[i];
    const amount = row?.a ?? 0;
    gross += c * amount;
    tiers.push({ tier: i + 1, count: c, amount, winners: row?.w ?? 0 });
  });
  const tax = prizeTax(gross);
  return { counts, tiers, gross, tax, net: gross - tax };
}

// ---------- model built from the archive ----------
/** Stored in the archive manifest so the Worker and the apps share one estimate. */
export interface LottoModel {
  n: number;                 // draws with a full prize table used
  from: string; to: string;
  poolMean: number[];        // mean amount per winner, regular form, tiers 3..8 (index 0..5), recent 2 years, not at the cap
  volA: number; volB: number;  // ln(tables) = volA + volB * ln(jackpot)  (tables = regular + double)
  volResidSd: number;
  calib: { predicted: number; actual: number; ratio: number; lo: number; hi: number }; // jackpot winners, model vs real
  popBeta: number;           // ln(winners / expected) per 1 popularity point (tiers 5..6), from the archive
  popBetaSe: number;
  alertEv: number;           // jackpot alert: 75th percentile of the regular form's EV per ₪ over the last year
}
/** A neutral 2-table regular form, for EVs that should not depend on the numbers. */
export const NEUTRAL_TICKET: LottoTicket = { form: 'regular', double: false, tables: [{ nums: [3, 11, 19, 26, 33, 37], strong: [4] }, { nums: [5, 14, 22, 29, 34, 36], strong: [2] }] };

/** Tables sold in a draw, from the small tiers (they have thousands of winners). */
export function tablesSold(d: Pick<LottoDraw, 'reg' | 'dbl'>): { reg: number; dbl: number } | null {
  if (!d.reg) return null;
  const est = (rows: TierRow[]) => { const w = rows[5].w + rows[6].w + rows[7].w; const p = TIER_P[5] + TIER_P[6] + TIER_P[7]; return w / p; };
  return { reg: est(d.reg), dbl: d.dbl ? est(d.dbl) : 0 };
}

export function buildModel(draws: LottoDraw[]): LottoModel {
  const full = draws.filter((d) => d.reg && d.dbl && d.first).sort((a, b) => a.date.localeCompare(b.date));
  const last = full.at(-1);
  const cut = last ? `${Number(last.date.slice(0, 4)) - 2}${last.date.slice(4)}` : '';
  const recent = full.filter((d) => d.date >= cut && (d.first ?? 0) < LOTTO.prizes.first.cap);
  const poolMean = [2, 3, 4, 5, 6, 7].map((i) => mean(recent.map((d) => d.reg![i].a).filter((a) => a > 0)));
  // ticket volume vs jackpot
  const xs: number[] = [], ys: number[] = [];
  for (const d of full) { const t = tablesSold(d)!; xs.push(Math.log(d.first!)); ys.push(Math.log(t.reg + t.dbl)); }
  const { a, b, sd } = linreg(xs, ys);
  // calibration: predicted vs real first-prize winners
  let predicted = 0, actual = 0;
  for (const d of full) { const t = tablesSold(d)!; predicted += (t.reg + t.dbl) / TOTAL_COMBOS; actual += d.reg![0].w + d.dbl![0].w; }
  const ratio = predicted ? actual / predicted : 1;
  const [lo, hi] = poissonCi(actual).map((x) => (predicted ? x / predicted : 1));
  // popularity: winners in tiers 5..8 vs expected, against the score of the drawn numbers
  const px: number[] = [], py: number[] = [];
  for (const d of full) {
    const t = tablesSold(d)!;
    const tot = t.reg + t.dbl;
    const w = d.reg![4].w + d.reg![5].w + (d.dbl?.[4].w ?? 0) + (d.dbl?.[5].w ?? 0); // 4 matches: most sensitive to the combination
    const e = tot * (TIER_P[4] + TIER_P[5]);
    if (w > 0 && e > 0) { px.push(popularity(d.nums).score); py.push(Math.log(w / e)); }
  }
  const pr = linreg(px, py);
  const model: LottoModel = {
    n: full.length, from: full[0]?.date ?? '', to: last?.date ?? '',
    poolMean: poolMean.map((x) => Math.round(x)),
    volA: round(a, 4), volB: round(b, 4), volResidSd: round(sd, 4),
    calib: { predicted: round(predicted, 1), actual, ratio: round(ratio, 3), lo: round(lo, 3), hi: round(hi, 3) },
    popBeta: round(pr.b, 5), popBetaSe: round(pr.se, 5), alertEv: 0,
  };
  const yearAgo = last ? `${Number(last.date.slice(0, 4)) - 1}${last.date.slice(4)}` : '';
  const evs = full.filter((d) => d.date > yearAgo).map((d) => lottoEv(NEUTRAL_TICKET, { first: d.first!, second: d.second ?? LOTTO.prizes.second.base }, model).ev).sort((a, b) => a - b);
  model.alertEv = evs.length ? round(evs[Math.floor(evs.length * 0.75)], 4) : 0;
  return model;
}

// ---------- EV ----------
export interface LottoJackpot { first: number; second: number }
export interface LottoEv {
  cost: number; combos: number;
  ev: number;            // expected net return per ₪ (after tax), 1 = break-even
  evLo: number; evHi: number;  // range from the sharing estimate
  pAny: number;          // P(any prize)
  pFirst: number;        // P(first prize)
  sharers: { expected: number; lo: number; hi: number };  // other first-prize winners expected
  firstShare: number;    // expected first-prize amount if won (gross, after sharing)
  tiers: { tier: number; he: string; p: number; gross: number; net: number }[];
}
/** E[1/(1+X)] for X ~ Poisson(λ). */
export const shareFactor = (lam: number) => (lam < 1e-9 ? 1 : (1 - Math.exp(-lam)) / lam);

/** Other winning tables expected for the first prize, given the jackpot and the combination's popularity. */
export function expectedSharers(model: LottoModel, jackpot: number, popScore?: number) {
  const tables = Math.exp(model.volA + model.volB * Math.log(jackpot));
  const pop = popScore === undefined ? 1 : Math.exp(clamp(model.popBeta * (popScore - POP_MEAN), -1.5, 1.5));
  const base = (tables / TOTAL_COMBOS) * pop;
  return { expected: base * model.calib.ratio, lo: base * model.calib.lo * Math.exp(-model.volResidSd), hi: base * model.calib.hi * Math.exp(model.volResidSd), tables };
}

export function lottoEv(t: LottoTicket, jp: LottoJackpot, model: LottoModel, tax: Tax = TAX): LottoEv {
  const f = t.double ? LOTTO.prizes.doubleFactor : 1;
  const cost = ticketCost({ ...t, draws: 1 });
  const combos = ticketCombos(t);
  const pop = t.tables.length ? mean(t.tables.map((tb) => popularity(tb.nums.slice(0, 6)).score)) : POP_MEAN;
  const sh = expectedSharers(model, jp.first, pop);
  const boost = jp.first >= LOTTO.prizes.first.cap ? LOTTO.prizes.pool.capBoost : 1;
  const amountFor = (i: number, lam: number) => i === 0 ? jp.first * f * shareFactor(lam) : i === 1 ? jp.second * f * shareFactor(lam * (S - 1)) : model.poolMean[i - 2] * boost * f;
  const evAt = (lam: number) => {
    let ev = 0;
    for (let i = 0; i < 8; i++) { const g = amountFor(i, lam); ev += combos * TIER_P[i] * (g - prizeTax(g, tax)); }
    return ev / cost;
  };
  const tiers = LOTTO.tiers.map((tr, i) => { const g = amountFor(i, sh.expected); return { tier: tr.id, he: tr.he, p: combos * TIER_P[i], gross: Math.round(g), net: Math.round(g - prizeTax(g, tax)) }; });
  const pAny = 1 - Math.pow(1 - TIER_P.reduce((a, b) => a + b, 0), combos); // combos of one form are not independent; close enough for display
  return {
    cost, combos, ev: evAt(sh.expected), evLo: evAt(sh.hi), evHi: evAt(sh.lo), pAny, pFirst: combos * TIER_P[0],
    sharers: { expected: round(sh.expected, 3), lo: round(sh.lo, 3), hi: round(sh.hi, 3) }, firstShare: Math.round(amountFor(0, sh.expected)), tiers,
  };
}

/** EV for each form type at the current jackpot (one ticket of the smallest size). */
export function lottoEvTable(jp: LottoJackpot, model: LottoModel) {
  const rows: { form: LottoForm; double: boolean; he: string; cost: number; ev: number; evLo: number; evHi: number; pFirst: number }[] = [];
  for (const double of [false, true]) {
    const sample = randomTicket('regular', double, 2, cryptoRng);
    for (const form of ['regular', ...SYS_TYPES] as LottoForm[]) {
      const t = form === 'regular' ? sample : randomTicket(form, double, 1, cryptoRng);
      const e = lottoEv(t, jp, model);
      rows.push({ form, double, he: formHe(t), cost: e.cost, ev: e.ev, evLo: e.evLo, evHi: e.evHi, pFirst: e.pFirst });
    }
  }
  return rows;
}

// ---------- popularity ----------
/** Layout of the 37 numbers on the slip: rows of 7 (1–7, 8–14, …). */
export const SLIP_COLS = 7;
export const POP_MEAN = 20; // mean score of a uniformly random combination (median 13; checked in tests)
export interface PopScore { score: number; reasons: string[] }

/** 0 (rarely chosen) … 100 (very popular). Penalises birthdays, runs, slip patterns, one decade, multiples and past winners. */
export function popularity(nums: number[], past?: Set<string>): PopScore {
  const a = [...nums].sort((x, y) => x - y);
  let s = 0;
  const reasons: string[] = [];
  const le31 = a.filter((x) => x <= 31).length, le12 = a.filter((x) => x <= 12).length;
  if (le31 === 6) { s += 30; reasons.push('כל המספרים עד 31 (תאריכים)'); } else if (le31 === 5) s += 6;
  if (le12 >= 3) { s += 4 * (le12 - 2); if (le12 >= 4) reasons.push('הרבה מספרים עד 12 (חודשים)'); }
  let consec = 0, longest = 1, run = 1;
  for (let i = 1; i < a.length; i++) { if (a[i] === a[i - 1] + 1) { consec++; run++; longest = Math.max(longest, run); } else run = 1; }
  s += consec * 5 + (longest >= 3 ? (longest - 2) * 10 : 0);
  if (longest >= 3) reasons.push(`רצף של ${longest} מספרים`);
  const gaps = a.slice(1).map((x, i) => x - a[i]);
  if (gaps.every((g) => g === gaps[0])) { s += 25; reasons.push('קפיצות שוות (סדרה חשבונית)'); }
  for (const m of [2, 3, 4, 5, 6, 7]) if (a.every((x) => x % m === 0)) { s += 20; reasons.push(`כולם כפולות של ${m}`); break; }
  const decades = new Map<number, number>();
  for (const x of a) decades.set(Math.floor(x / 10), (decades.get(Math.floor(x / 10)) ?? 0) + 1);
  const maxDec = Math.max(...decades.values());
  if (maxDec >= 4) { s += (maxDec - 3) * 8; reasons.push(`${maxDec} מספרים מאותה עשירייה`); }
  const rows = new Map<number, number>(), cols = new Map<number, number>();
  for (const x of a) { const r = Math.floor((x - 1) / SLIP_COLS), c = (x - 1) % SLIP_COLS; rows.set(r, (rows.get(r) ?? 0) + 1); cols.set(c, (cols.get(c) ?? 0) + 1); }
  const maxRow = Math.max(...rows.values()), maxCol = Math.max(...cols.values());
  if (maxRow >= 4) { s += (maxRow - 3) * 7; reasons.push('שורה בטופס'); }
  if (maxCol >= 4) { s += (maxCol - 3) * 7; reasons.push('עמודה בטופס'); }
  const pos = a.map((x) => [Math.floor((x - 1) / SLIP_COLS), (x - 1) % SLIP_COLS]);
  const diag = (d: number) => Math.max(...[...groupBy(pos.map(([r, c]) => r - d * c))].map(([, n]) => n));
  if (Math.max(diag(1), diag(-1)) >= 4) { s += 10; reasons.push('אלכסון בטופס'); }
  if (past?.has(a.join(','))) { s += 25; reasons.push('הצירוף כבר זכה בעבר'); }
  return { score: Math.min(100, Math.round(s)), reasons };
}
function groupBy(keys: number[]) { const m = new Map<number, number>(); for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1); return m; }

// ---------- generator ----------
export type Rng = () => number;
export const cryptoRng: Rng = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
export function seededRng(seed: number): Rng { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
export function randomNums(count: number, rng: Rng): number[] {
  const pool = Array.from({ length: N }, (_, i) => i + 1);
  for (let i = 0; i < count; i++) { const j = i + Math.floor(rng() * (N - i)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return pool.slice(0, count).sort((a, b) => a - b);
}
export function randomStrong(count: number, rng: Rng): number[] {
  const pool = Array.from({ length: S }, (_, i) => i + 1);
  for (let i = 0; i < count; i++) { const j = i + Math.floor(rng() * (S - i)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  return pool.slice(0, count).sort((a, b) => a - b);
}
/** Random combination with a low popularity score (keeps drawing until the score is at most maxScore). */
export function quietNums(rng: Rng, maxScore = 4, past?: Set<string>): { nums: number[]; pop: PopScore } {
  let best: { nums: number[]; pop: PopScore } | null = null;
  for (let i = 0; i < 400; i++) {
    const nums = randomNums(K, rng);
    const pop = popularity(nums, past);
    if (!best || pop.score < best.pop.score) best = { nums, pop };
    if (pop.score <= maxScore && nums.some((x) => x > 31)) return { nums, pop };
  }
  return best!;
}
export function randomTicket(form: LottoForm, double: boolean, tables: number, rng: Rng, quiet = false, past?: Set<string>): LottoTicket {
  if (form === 'regular') return { form, double, tables: Array.from({ length: tables }, () => ({ nums: quiet ? quietNums(rng, 4, past).nums : randomNums(K, rng), strong: randomStrong(1, rng) })) };
  const def = LOTTO.forms.system.types[form];
  const n = sysNumbers(form)[0];
  let nums = randomNums(n, rng);
  if (quiet && n === K) nums = quietNums(rng, 4, past).nums;
  return { form, double, tables: [{ nums, strong: randomStrong(def.strongs, rng) }] };
}

// ---------- fairness ----------
export interface LottoTest { id: 'nums-gof' | 'strong-gof' | 'nums-runs' | 'strong-runs'; he: string; stat: number; p: number; pAdj: number }
export const LOTTO_TESTS = 4;
export function lottoTests(draws: Pick<LottoDraw, 'nums' | 'strong'>[]): LottoTest[] {
  const nc = new Array(N).fill(0), sc = new Array(S).fill(0);
  for (const d of draws) { d.nums.forEach((x) => nc[x - 1]++); sc[d.strong - 1]++; }
  const g1 = chiSquareGof(nc), g2 = chiSquareGof(sc);
  // runs: is the sum above the median? is the strong number above 4? (4 itself is dropped)
  const sums = draws.map((d) => d.nums.reduce((a, b) => a + b, 0));
  const med = [...sums].sort((a, b) => a - b)[Math.floor(sums.length / 2)] ?? 0;
  const r1 = runsOf(sums.filter((x) => x !== med).map((x) => x > med));
  const r2 = runsOf(draws.filter((d) => d.strong !== 4).map((d) => d.strong > 4));
  const mk = (id: LottoTest['id'], he: string, stat: number, p: number): LottoTest => ({ id, he, stat: round(stat, 3), p, pAdj: Math.min(1, p * LOTTO_TESTS) });
  return [
    mk('nums-gof', 'כל מספר עולה באותה תדירות', g1.stat, g1.p),
    mk('strong-gof', 'כל מספר חזק עולה באותה תדירות', g2.stat, g2.p),
    mk('nums-runs', 'אין רצפים חריגים (סכום גבוה/נמוך)', r1.z, r1.p),
    mk('strong-runs', 'אין רצפים חריגים במספר החזק', r2.z, r2.p),
  ];
}
function runsOf(seq: boolean[]) {
  let runs = seq.length ? 1 : 0;
  for (let i = 1; i < seq.length; i++) if (seq[i] !== seq[i - 1]) runs++;
  const n1 = seq.filter(Boolean).length;
  return runsTest(n1, seq.length - n1, runs);
}
export interface LottoBias { active: boolean; n: number; discovery: LottoTest[]; validation: LottoTest[]; reasons: string[] }
/** Same rule as Chance: significant after Bonferroni (p < 0.001) in the older part AND in the newest third. */
export function lottoBias(draws: Pick<LottoDraw, 'nums' | 'strong'>[]): LottoBias {
  const cut = Math.floor(draws.length * 2 / 3);
  const discovery = lottoTests(draws.slice(0, cut)), validation = lottoTests(draws.slice(cut));
  const reasons = discovery.filter((t, i) => t.pAdj < ALPHA && validation[i].pAdj < ALPHA).map((t) => t.he);
  return { active: reasons.length > 0, n: draws.length, discovery, validation, reasons };
}

// ---------- simulator ----------
export type LottoStrategy = 'random' | 'quiet' | 'double' | 'threshold';
export const LOTTO_STRATEGIES: Record<LottoStrategy, { he: string; desc: string }> = {
  random: { he: 'אקראי', desc: 'לוטו רגיל, 2 טבלאות אקראיות בכל הגרלה' },
  quiet: { he: 'צירופים שקטים', desc: '2 טבלאות עם ציון פופולריות נמוך בכל הגרלה' },
  double: { he: 'דאבל', desc: 'דאבל לוטו, 2 טבלאות אקראיות בכל הגרלה' },
  threshold: { he: 'רק כשהקופה גבוהה', desc: '2 טבלאות שקטות, רק כשהפרס הראשון מעל הסף' },
};
export interface LottoSimSeries { id: LottoStrategy; he: string; points: number[]; spent: number; won: number; tickets: number; wins: number; best: number }

/** Backtest on every draw that has the official prize table. Prizes are the real amounts of that draw;
 *  a first or second prize is split with the real winners of that draw plus us. Same monthly budget for all. */
export function lottoSimulate(opts: { draws: LottoDraw[]; budget: number; threshold: number; seed?: number; points?: number }) {
  const draws = opts.draws.filter((d) => d.reg && d.dbl && d.first).sort((a, b) => a.date.localeCompare(b.date));
  const ids: LottoStrategy[] = ['random', 'quiet', 'double', 'threshold'];
  const rngs = ids.map((_, i) => seededRng((opts.seed ?? 11) * 97 + i));
  const st = ids.map((id) => ({ id, he: LOTTO_STRATEGIES[id].he, points: [] as number[], spent: 0, won: 0, tickets: 0, wins: 0, best: 0, monthSpent: 0 }));
  const every = Math.max(1, Math.floor(draws.length / (opts.points ?? 200)));
  let lastMonth = '';
  draws.forEach((d, di) => {
    const month = d.date.slice(0, 7);
    if (month !== lastMonth) { st.forEach((s) => (s.monthSpent = 0)); lastMonth = month; }
    st.forEach((s, k) => {
      if (s.id === 'threshold' && (d.first ?? 0) < opts.threshold) return;
      const t = randomTicket('regular', s.id === 'double', 2, rngs[k], s.id === 'quiet' || s.id === 'threshold');
      const cost = ticketCost(t);
      if (s.monthSpent + cost > opts.budget) return;
      const counts = tierCounts(t, d.nums, d.strong);
      const f = t.double ? 2 : 1;
      let gross = 0;
      counts.forEach((c, i) => {
        if (!c) return;
        if (i <= 1) {
          const pot = i === 0 ? d.first! : d.second ?? LOTTO.prizes.second.base;
          const heads = d.reg![i].w + d.dbl![i].w + c;
          gross += c * (pot / heads) * f;
        } else gross += c * (t.double ? d.dbl![i].a : d.reg![i].a);
      });
      const net = gross - prizeTax(gross);
      s.spent += cost; s.monthSpent += cost; s.won += net; s.tickets++;
      if (net > 0) s.wins++;
      s.best = Math.max(s.best, net);
    });
    if (di % every === 0 || di === draws.length - 1) st.forEach((s) => s.points.push(Math.round(s.won - s.spent)));
  });
  return { series: st.map(({ monthSpent: _m, ...s }) => s) as LottoSimSeries[], draws: draws.length, from: draws[0]?.date ?? '', to: draws.at(-1)?.date ?? '' };
}

// ---------- helpers ----------
function mean(a: number[]) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }
function round(x: number, d: number) { const f = 10 ** d; return Math.round(x * f) / f; }
function clamp(x: number, a: number, b: number) { return Math.max(a, Math.min(b, x)); }
function linreg(xs: number[], ys: number[]) {
  const n = xs.length;
  if (n < 3) return { a: ys[0] ?? 0, b: 0, sd: 0, se: 0 };
  const mx = mean(xs), my = mean(ys);
  let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
  const b = sxx ? sxy / sxx : 0, a = my - b * mx;
  let ss = 0;
  for (let i = 0; i < n; i++) ss += (ys[i] - a - b * xs[i]) ** 2;
  const sd = Math.sqrt(ss / (n - 2));
  return { a, b, sd, se: sxx ? sd / Math.sqrt(sxx) : 0 };
}
/** 95% interval for a Poisson count (Wilson–Hilferty). */
function poissonCi(k: number): [number, number] {
  const z = 1.96;
  const lo = k === 0 ? 0 : k * (1 - 1 / (9 * k) - z / (3 * Math.sqrt(k))) ** 3;
  const k1 = k + 1;
  const hi = k1 * (1 - 1 / (9 * k1) + z / (3 * Math.sqrt(k1))) ** 3;
  return [lo, hi];
}

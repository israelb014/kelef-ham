// Fairness tests: chi-square goodness of fit per suit, independence of consecutive draws, Wald–Wolfowitz runs test.
// All tests run on aggregates, so the Worker can feed them from SQL and the app from the raw archive.
import { N_CARDS, N_SUITS, SUITS } from './rules';

// ---------- special functions ----------
function lnGamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (const v of c) ser += v / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

/** Regularized upper incomplete gamma Q(a, x). */
export function gammaQ(a: number, x: number): number {
  if (x < 0 || a <= 0) return NaN;
  if (x === 0) return 1;
  const gln = lnGamma(a);
  if (x < a + 1) {
    let ap = a, sum = 1 / a, del = sum;
    for (let n = 0; n < 1000; n++) { ap++; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 1e-15) break; }
    return Math.max(0, 1 - sum * Math.exp(-x + a * Math.log(x) - gln));
  }
  let b = x + 1 - a, c = 1 / 1e-300, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c; h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.exp(-x + a * Math.log(x) - gln) * h;
}
export const chi2Sf = (stat: number, df: number) => gammaQ(df / 2, stat / 2);

/** Two-sided normal p-value. */
export function normal2Sided(z: number): number {
  return erfc(Math.abs(z) / Math.SQRT2);
}
function erfc(x: number): number {
  // Numerical Recipes erfc (fractional error < 1.2e-7)
  const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

// ---------- aggregates ----------
export interface SuitAgg {
  counts: number[];       // [8]
  trans: number[][];      // [8][8] previous card -> next card
  n1: number; n2: number; // high (J,Q,K,A) / low (7..10) counts
  runs: number;           // runs in the high/low sequence
}
export interface Agg { n: number; suits: SuitAgg[] }

export function emptyAgg(): Agg {
  return { n: 0, suits: Array.from({ length: N_SUITS }, () => ({ counts: Array(N_CARDS).fill(0), trans: Array.from({ length: N_CARDS }, () => Array(N_CARDS).fill(0)), n1: 0, n2: 0, runs: 0 })) };
}

/** cards: flat array, 4 per draw in chronological order. Window [from, to). */
export function aggregate(cards: ArrayLike<number>, from = 0, to = cards.length / 4): Agg {
  const a = emptyAgg();
  a.n = Math.max(0, to - from);
  for (let s = 0; s < N_SUITS; s++) {
    const sa = a.suits[s];
    let prev = -1, prevHigh = -1;
    for (let i = from; i < to; i++) {
      const c = cards[i * 4 + s];
      sa.counts[c]++;
      if (prev >= 0) sa.trans[prev][c]++;
      const high = c >= 4 ? 1 : 0;
      if (high) sa.n1++; else sa.n2++;
      if (high !== prevHigh) sa.runs++;
      prev = c; prevHigh = high;
    }
  }
  return a;
}

// ---------- tests ----------
export interface TestResult {
  id: string;
  kind: 'gof' | 'indep' | 'runs';
  suit: number;
  stat: number;
  df?: number;
  p: number;
  pAdj: number;
  extra?: Record<string, number>;
}

export function chiSquareGof(counts: number[]) {
  const n = counts.reduce((a, b) => a + b, 0);
  const e = n / counts.length;
  const stat = e > 0 ? counts.reduce((s, o) => s + (o - e) ** 2 / e, 0) : 0;
  const df = counts.length - 1;
  return { stat, df, p: n ? chi2Sf(stat, df) : 1 };
}

export function chiSquareIndependence(m: number[][]) {
  const rows = m.map((r) => r.reduce((a, b) => a + b, 0));
  const cols = m[0].map((_, j) => m.reduce((a, r) => a + r[j], 0));
  const n = rows.reduce((a, b) => a + b, 0);
  let stat = 0;
  const ri = rows.map((v, i) => (v > 0 ? i : -1)).filter((i) => i >= 0);
  const cj = cols.map((v, j) => (v > 0 ? j : -1)).filter((j) => j >= 0);
  for (const i of ri) for (const j of cj) { const e = (rows[i] * cols[j]) / n; stat += (m[i][j] - e) ** 2 / e; }
  const df = Math.max(1, (ri.length - 1) * (cj.length - 1));
  return { stat, df, p: n ? chi2Sf(stat, df) : 1 };
}

export function runsTest(n1: number, n2: number, runs: number) {
  const n = n1 + n2;
  if (!n1 || !n2) return { z: 0, p: 1, expected: 0 };
  const mu = (2 * n1 * n2) / n + 1;
  const v = (2 * n1 * n2 * (2 * n1 * n2 - n)) / (n * n * (n - 1));
  const z = (runs - mu) / Math.sqrt(v);
  return { z, p: normal2Sided(z), expected: mu };
}

export const TESTS_PER_WINDOW = N_SUITS * 3;

export function runTests(a: Agg): TestResult[] {
  const out: TestResult[] = [];
  const m = TESTS_PER_WINDOW;
  a.suits.forEach((sa, s) => {
    const g = chiSquareGof(sa.counts);
    out.push({ id: `gof-${s}`, kind: 'gof', suit: s, stat: g.stat, df: g.df, p: g.p, pAdj: Math.min(1, g.p * m) });
    const ind = chiSquareIndependence(sa.trans);
    out.push({ id: `indep-${s}`, kind: 'indep', suit: s, stat: ind.stat, df: ind.df, p: ind.p, pAdj: Math.min(1, ind.p * m) });
    const r = runsTest(sa.n1, sa.n2, sa.runs);
    out.push({ id: `runs-${s}`, kind: 'runs', suit: s, stat: r.z, p: r.p, pAdj: Math.min(1, r.p * m), extra: { runs: sa.runs, expected: r.expected } });
  });
  return out;
}

export const ALPHA = 0.001;

export interface BiasDecision {
  active: boolean;
  discoveryN: number;
  validationN: number;
  biasedCards: (number | null)[]; // per suit: the over-represented card, or null
  reasons: string[];
  discovery: TestResult[];
  validation: TestResult[];
  checkedAt?: string;
}

/** Out-of-sample rule: a suit is biased only if its goodness-of-fit test is significant (Bonferroni p < 0.001)
 *  in the discovery window AND again in the later, separate validation window, and the most over-represented
 *  card in validation was also above expectation in discovery. */
export function decideBias(discovery: Agg, validation: Agg): BiasDecision {
  const d = runTests(discovery), v = runTests(validation);
  const biased: (number | null)[] = Array(N_SUITS).fill(null);
  const reasons: string[] = [];
  for (let s = 0; s < N_SUITS; s++) {
    const dg = d.find((t) => t.id === `gof-${s}`)!, vg = v.find((t) => t.id === `gof-${s}`)!;
    if (dg.pAdj < ALPHA && vg.pAdj < ALPHA) {
      const vc = validation.suits[s].counts, dc = discovery.suits[s].counts;
      const best = vc.indexOf(Math.max(...vc));
      if (dc[best] > discovery.n / N_CARDS) {
        biased[s] = best;
        reasons.push(`${SUITS[s].he}: הטיה מובהקת בשני החלונות`);
      }
    }
  }
  return { active: biased.some((c) => c !== null), discoveryN: discovery.n, validationN: validation.n, biasedCards: biased, reasons, discovery: d, validation: v };
}

export const VALIDATION_SIZE = 10000;

export function splitForBias(total: number) {
  const v = Math.min(VALIDATION_SIZE, Math.floor(total / 3));
  return { discovery: [0, total - v] as const, validation: [total - v, total] as const };
}

// ---------- plain Hebrew ----------
export function pText(p: number): string {
  if (p < 1e-6) return 'פחות מ-0.000001';
  if (p < 0.001) return p.toExponential(1);
  return p.toFixed(p < 0.01 ? 4 : 3);
}

export function verdict(results: TestResult[]): { level: 'ok' | 'watch' | 'bias'; text: string } {
  const minAdj = Math.min(...results.map((r) => r.pAdj));
  if (minAdj < ALPHA) return { level: 'bias', text: 'נמצאה סטייה חריגה מאוד. היא תחשב אמיתית רק אם תחזור בחלון זמן נפרד.' };
  if (minAdj < 0.05) return { level: 'watch', text: 'יש סטייה קטנה, אבל בבדיקה של 12 מבחנים יחד זה עדיין בגדר מקרי.' };
  return { level: 'ok', text: 'ההגרלות נראות אקראיות לגמרי. שום קלף לא "חם" באמת.' };
}

export const KIND_HE: Record<TestResult['kind'], { name: string; q: string }> = {
  gof: { name: 'שכיחות הקלפים', q: 'האם כל קלף יוצא בערך באותה תדירות?' },
  indep: { name: 'תלות בין הגרלות', q: 'האם הקלף שיצא משפיע על הקלף בהגרלה הבאה?' },
  runs: { name: 'רצפים', q: 'האם יש יותר מדי (או מעט מדי) רצפים של קלפים גבוהים ונמוכים?' },
};

import { describe, it, expect } from 'vitest';
import { aggregate, runTests, decideBias, chi2Sf, chiSquareGof, runsTest, splitForBias, verdict, gammaQ } from '../src/shared/stats';
import { seededRng } from '../src/shared/strategy';

function fairDraws(n: number, seed: number) {
  const r = seededRng(seed), a = new Uint8Array(n * 4);
  for (let i = 0; i < a.length; i++) a[i] = Math.floor(r() * 8);
  return a;
}
/** ♥ (suit 1): card A (7) comes out with probability 1/8 + extra. */
function biasedDraws(n: number, seed: number, extra = 0.03) {
  const r = seededRng(seed), a = fairDraws(n, seed + 1);
  for (let i = 0; i < n; i++) if (r() < extra * 8 / 7) a[i * 4 + 1] = 7;
  return a;
}
/** ♠ repeats the previous card 30% of the time (dependence between consecutive draws). */
function stickyDraws(n: number, seed: number) {
  const r = seededRng(seed), a = fairDraws(n, seed + 2);
  for (let i = 1; i < n; i++) if (r() < 0.3) a[i * 4] = a[(i - 1) * 4];
  return a;
}
/** ♦ alternates high/low far too often (too many runs). */
function alternatingDraws(n: number, seed: number) {
  const r = seededRng(seed), a = fairDraws(n, seed + 3);
  for (let i = 0; i < n; i++) a[i * 4 + 2] = (i % 2 ? 4 : 0) + Math.floor(r() * 4);
  return a;
}

describe('distribution functions', () => {
  it('chi-square survival matches known values', () => {
    expect(chi2Sf(14.067, 7)).toBeCloseTo(0.05, 3);
    expect(chi2Sf(24.322, 7)).toBeCloseTo(0.001, 4);
    expect(chi2Sf(66.339, 49)).toBeCloseTo(0.05, 3);
    expect(gammaQ(1, 2)).toBeCloseTo(Math.exp(-2), 10);
  });
  it('runs test z for a perfect alternation is large', () => {
    expect(runsTest(50, 50, 100).p).toBeLessThan(1e-10);
    expect(runsTest(50, 50, 51).p).toBeGreaterThan(0.5);
  });
  it('gof of perfectly even counts has p = 1', () => {
    expect(chiSquareGof([10, 10, 10, 10, 10, 10, 10, 10]).p).toBeCloseTo(1, 6);
  });
});

describe('fairness on synthetic data', () => {
  it('fair draws: no test is significant after Bonferroni (20 seeds)', () => {
    let falseAlarms = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const t = runTests(aggregate(fairDraws(20000, seed)));
      if (t.some((x) => x.pAdj < 0.001)) falseAlarms++;
    }
    expect(falseAlarms).toBe(0);
  });
  it('fair draws never turn on bias mode', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const a = fairDraws(50000, seed * 13);
      const sp = splitForBias(50000);
      const d = decideBias(aggregate(a, ...sp.discovery), aggregate(a, ...sp.validation));
      expect(d.active).toBe(false);
      expect(verdict(d.discovery).level).not.toBe('bias');
    }
  });
  it('biased ♥A is detected and turns on bias mode with the right card', () => {
    const a = biasedDraws(50000, 5);
    const sp = splitForBias(50000);
    const d = decideBias(aggregate(a, ...sp.discovery), aggregate(a, ...sp.validation));
    expect(d.active).toBe(true);
    expect(d.biasedCards).toEqual([null, 7, null, null]);
    const gof = d.validation.find((x) => x.id === 'gof-1')!;
    expect(gof.pAdj).toBeLessThan(0.001);
  });
  it('bias only in the old window does not pass the out-of-sample check', () => {
    const old = biasedDraws(40000, 9), fresh = fairDraws(10000, 99);
    const a = new Uint8Array(200000); a.set(old); a.set(fresh, old.length);
    const sp = splitForBias(50000);
    const d = decideBias(aggregate(a, ...sp.discovery), aggregate(a, ...sp.validation));
    expect(d.discovery.find((x) => x.id === 'gof-1')!.pAdj).toBeLessThan(0.001);
    expect(d.active).toBe(false);
  });
  it('dependence between consecutive draws is detected', () => {
    const t = runTests(aggregate(stickyDraws(20000, 3)));
    expect(t.find((x) => x.id === 'indep-0')!.pAdj).toBeLessThan(0.001);
    expect(t.find((x) => x.id === 'indep-1')!.pAdj).toBeGreaterThan(0.001);
  });
  it('too many high/low runs are detected', () => {
    const t = runTests(aggregate(alternatingDraws(20000, 4)));
    expect(t.find((x) => x.id === 'runs-2')!.pAdj).toBeLessThan(0.001);
    expect(t.find((x) => x.id === 'runs-0')!.pAdj).toBeGreaterThan(0.001);
  });
});

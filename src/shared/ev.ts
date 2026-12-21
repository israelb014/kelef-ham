// Expected-value engine. Everything here is derived from rules.json only.
import { RULES, GAME_IDS, N_CARDS, type GameId, type Rules } from './rules';

/** A ticket's picks: one array per suit (♠♥♦♣), empty = suit not played. Regular form = 1 card in each played suit. */
export type Picks = number[][];

export interface TicketSpec {
  game: GameId;
  picks: Picks;
  stake: number; // ₪ per combination per draw
  draws: number; // number of consecutive draws
}

/** Israeli withholding tax on one form's prize in one draw (pais.co.il tax calculator). */
export function prizeTax(gross: number, rules: Rules = RULES): number {
  const t = rules.tax;
  let tax = 0;
  if (gross <= t.exempt) tax = 0;
  else if (gross < t.noExemptFrom) tax = t.rate * (gross - t.exempt) * 2;
  else tax = t.rate * gross;
  if (tax < 0) tax = 0;
  if (gross > t.surtaxFrom) tax += (gross - t.surtaxFrom) * t.surtaxRate;
  return tax;
}
export const netPrize = (gross: number, rules: Rules = RULES) => gross - prizeTax(gross, rules);

export function multiplier(game: GameId, hits: number, rules: Rules = RULES): number {
  return rules.games[game].prizes[String(hits)] ?? 0;
}

function binom(n: number, k: number): number {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

/** P(exactly h of k chosen cards are drawn), one card per suit, 8 cards per suit. */
export function hitProb(k: number, h: number): number {
  const p = 1 / N_CARDS;
  return binom(k, h) * p ** h * (1 - p) ** (k - h);
}

export function playedSuits(picks: Picks): number[] {
  return picks.map((a, i) => (a.length ? i : -1)).filter((i) => i >= 0);
}
export function combos(picks: Picks): number {
  const used = picks.filter((a) => a.length);
  return used.length ? used.reduce((m, a) => m * a.length, 1) : 0;
}
export const isSystem = (picks: Picks) => picks.some((a) => a.length > 1);
export const ticketCost = (t: TicketSpec) => combos(t.picks) * t.stake * t.draws;

export function validateTicket(t: TicketSpec, rules: Rules = RULES): string | null {
  const g = rules.games[t.game];
  if (!g) return 'סוג משחק לא מוכר';
  if (!Array.isArray(t.picks) || t.picks.length !== 4) return 'מבנה קלפים שגוי';
  for (const a of t.picks) {
    if (!Array.isArray(a)) return 'מבנה קלפים שגוי';
    if (new Set(a).size !== a.length) return 'קלף כפול באותה סדרה';
    if (a.some((c) => !Number.isInteger(c) || c < 0 || c >= N_CARDS)) return 'קלף לא חוקי';
    if (a.length > rules.forms.system.maxCardsPerSuit) return `עד ${rules.forms.system.maxCardsPerSuit} קלפים בסדרה`;
  }
  if (playedSuits(t.picks).length !== g.suits) return `ב${g.he} בוחרים ${g.suits} סדרות`;
  const sys = isSystem(t.picks);
  const stakes = sys ? rules.forms.system.stakes : rules.forms.regular.stakes;
  if (!stakes.includes(t.stake)) return sys ? 'בשיטתי ההשקעה לצירוף היא 5 או 10 ₪' : 'סכום השקעה לא חוקי';
  if (!rules.forms.multiDraw.draws.includes(t.draws)) return 'מספר הגרלות לא חוקי';
  return null;
}

/** Gross prize of a ticket in a single draw. drawn = [♠,♥,♦,♣] card indices. Returns per-hit combo counts too. */
export function ticketPrize(t: Pick<TicketSpec, 'game' | 'picks' | 'stake'>, drawn: number[], rules: Rules = RULES) {
  const suits = playedSuits(t.picks);
  // polynomial over hits: coef[h] = number of combinations with exactly h hits
  let coef = [1];
  for (const s of suits) {
    const n = t.picks[s].length;
    const hit = t.picks[s].includes(drawn[s]);
    const next = new Array(coef.length + 1).fill(0);
    coef.forEach((c, h) => {
      if (hit) { next[h + 1] += c; next[h] += c * (n - 1); } else next[h] += c * n;
    });
    coef = next;
  }
  let gross = 0;
  coef.forEach((c, h) => { gross += c * multiplier(t.game, h, rules) * t.stake; });
  const bestHits = suits.filter((s) => t.picks[s].includes(drawn[s])).length;
  return { gross: round2(gross), net: round2(netPrize(gross, rules)), bestHits, byHits: coef };
}

const round2 = (x: number) => Math.round(x * 100) / 100;

export interface Distribution { outcomes: { p: number; gross: number; net: number }[] }

/** Exact prize distribution of one ticket in one draw (enumerates hit/miss per played suit). */
export function distribution(t: Pick<TicketSpec, 'game' | 'picks' | 'stake'>, rules: Rules = RULES): Distribution {
  const suits = playedSuits(t.picks);
  const outcomes: Distribution['outcomes'] = [];
  const k = suits.length;
  for (let mask = 0; mask < 1 << k; mask++) {
    let p = 1;
    let coef = [1];
    suits.forEach((s, i) => {
      const n = t.picks[s].length;
      const hit = (mask >> i) & 1;
      p *= hit ? n / N_CARDS : 1 - n / N_CARDS;
      const next = new Array(coef.length + 1).fill(0);
      coef.forEach((c, h) => { if (hit) { next[h + 1] += c; next[h] += c * (n - 1); } else next[h] += c * n; });
      coef = next;
    });
    if (p === 0) continue;
    let gross = 0;
    coef.forEach((c, h) => { gross += c * multiplier(t.game, h, rules) * t.stake; });
    outcomes.push({ p, gross, net: netPrize(gross, rules) });
  }
  return { outcomes };
}

export interface EvRow {
  key: string;
  game: GameId;
  gameHe: string;
  form: 'regular' | 'system';
  formHe: string;
  stake: number;
  combos: number;
  cost: number;        // per draw
  pAny: number;        // P(any prize > 0)
  pTop: number;        // P(top prize on at least one combination)
  topPrize: number;    // gross top prize of a single combination
  evPerShekel: number; // net of tax
  evGrossPerShekel: number;
  sdPerShekel: number; // standard deviation of net return per ₪
  taxed: boolean;      // top prize is taxed at this stake
}

export function evForTicket(t: Pick<TicketSpec, 'game' | 'picks' | 'stake'>, rules: Rules = RULES, prizeFactor = 1) {
  const d = distribution(t, rules);
  const cost = combos(t.picks) * t.stake;
  let e = 0, e2 = 0, eg = 0, pAny = 0;
  for (const o of d.outcomes) {
    const g = o.gross * prizeFactor;
    const n = netPrize(g, rules);
    e += o.p * n; e2 += o.p * n * n; eg += o.p * g;
    if (g > 0) pAny += o.p;
  }
  return { ev: e / cost, evGross: eg / cost, sd: Math.sqrt(Math.max(0, e2 - e * e)) / cost, pAny, cost };
}

/** Regular single-combination picks for a game: the first `suits` suits, card 0. (Card choice does not change EV.) */
export function samplePicks(game: GameId, perSuit = 1, rules: Rules = RULES): Picks {
  const k = rules.games[game].suits;
  return [0, 1, 2, 3].map((s) => (s < k ? Array.from({ length: s === 0 ? perSuit : 1 }, (_, i) => i) : []));
}

/** The full EV table: every game × every stake (regular) + systematic shapes. Sorted by EV per ₪, best first. */
export function evTable(rules: Rules = RULES, prizeFactor = 1): EvRow[] {
  const rows: EvRow[] = [];
  for (const game of GAME_IDS) {
    const g = rules.games[game];
    const k = g.suits;
    const top = g.prizes[String(k)];
    const shapes: { form: 'regular' | 'system'; picks: Picks; stakes: number[]; label: string }[] = [
      { form: 'regular', picks: samplePicks(game, 1, rules), stakes: rules.forms.regular.stakes, label: rules.forms.regular.he },
      { form: 'system', picks: samplePicks(game, 2, rules), stakes: rules.forms.system.stakes, label: `${rules.forms.system.he} (2 קלפים בסדרה אחת)` },
      { form: 'system', picks: [0, 1, 2, 3].map((s) => (s < k ? [0, 1, 2, 3] : [])), stakes: rules.forms.system.stakes, label: `${rules.forms.system.he} מלא (4 קלפים בכל סדרה)` },
    ];
    for (const sh of shapes) {
      for (const stake of sh.stakes) {
        const t = { game, picks: sh.picks, stake };
        const r = evForTicket(t, rules, prizeFactor);
        const n = combos(sh.picks);
        // P(at least one combination hits all k cards)
        const pTop = playedSuits(sh.picks).reduce((m, s) => m * (sh.picks[s].length / N_CARDS), 1);
        const topPrize = top * stake * prizeFactor;
        rows.push({
          key: `${game}:${sh.form}:${n}:${stake}`,
          game, gameHe: g.he, form: sh.form, formHe: sh.label, stake, combos: n, cost: r.cost,
          pAny: r.pAny, pTop, topPrize,
          evPerShekel: r.ev, evGrossPerShekel: r.evGross, sdPerShekel: r.sd,
          taxed: prizeTax(topPrize, rules) > 0,
        });
      }
    }
  }
  rows.sort((a, b) => b.evPerShekel - a.evPerShekel || a.sdPerShekel - b.sdPerShekel || a.cost - b.cost);
  return rows;
}

export type Profile = 'small' | 'big';
export const PROFILES: Record<Profile, { he: string; desc: string; test: (r: EvRow) => boolean }> = {
  small: { he: 'הרבה זכיות קטנות', desc: 'טפסים שזוכים במשהו לפחות בשליש מההגרלות', test: (r) => r.pAny >= 0.3 },
  big: { he: 'סיכוי לזכייה גדולה', desc: 'טפסים שהפרס העליון בהם הוא פי 1,000 ומעלה', test: (r) => r.topPrize / r.stake >= 1000 },
};

/** Best regular-form row inside a profile, given a max cost per draw. */
export function bestForProfile(profile: Profile, maxCost = Infinity, rules: Rules = RULES, prizeFactor = 1): EvRow | null {
  const rows = evTable(rules, prizeFactor).filter((r) => r.form === 'regular' && PROFILES[profile].test(r) && r.cost <= maxCost);
  if (!rows.length) return null;
  const bestEv = rows[0].evPerShekel;
  // among rows with the same (best) EV, take the largest stake that fits the allowance
  const same = rows.filter((r) => Math.abs(r.evPerShekel - bestEv) < 1e-9 && r.game === rows[0].game);
  return same.sort((a, b) => b.stake - a.stake)[0];
}

// Card-picking strategies, the daily recommendation and the backtest simulator.
import { N_CARDS, N_SUITS, RULES, type GameId, type Rules } from './rules';
import { bestForProfile, evForTicket, ticketPrize, type EvRow, type Picks, type Profile } from './ev';
import { budgetState, dailyAllowance, type MonthMoney } from './money';

export type StrategyId = 'hot' | 'cold' | 'due' | 'random' | 'engine';
export const STRATEGIES: Record<StrategyId, { he: string; desc: string }> = {
  hot: { he: 'חמים', desc: 'הקלף שיצא הכי הרבה ב-50 ההגרלות האחרונות' },
  cold: { he: 'קרים', desc: 'הקלף שיצא הכי מעט ב-50 ההגרלות האחרונות' },
  due: { he: 'מגיע לו', desc: 'הקלף שלא יצא הכי הרבה זמן' },
  random: { he: 'אקראי', desc: 'בחירה אקראית לגמרי' },
  engine: { he: 'מנוע EV', desc: 'סוג הטופס עם ההחזר הצפוי הגבוה ביותר, קלפים אקראיים' },
};

export type Rng = () => number;
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const cryptoRng: Rng = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;

/** Which suits a game plays when cards are random: random distinct suits. */
function chooseSuits(k: number, rng: Rng): number[] {
  const s = [0, 1, 2, 3];
  for (let i = 3; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [s[i], s[j]] = [s[j], s[i]]; }
  return s.slice(0, k).sort();
}

export function picksFrom(game: GameId, perSuitCard: (suit: number) => number, rng: Rng, rules: Rules = RULES, suits?: number[]): Picks {
  const k = rules.games[game].suits;
  const use = suits ?? (k === 4 ? [0, 1, 2, 3] : chooseSuits(k, rng));
  return [0, 1, 2, 3].map((s) => (use.includes(s) ? [perSuitCard(s)] : []));
}

/** History-based state, updated draw by draw. */
export class History {
  win: number[][] = Array.from({ length: N_SUITS }, () => Array(N_CARDS).fill(0));
  lastSeen: number[][] = Array.from({ length: N_SUITS }, () => Array(N_CARDS).fill(-1));
  constructor(private cards: ArrayLike<number>, public windowSize = 50) {}
  i = 0; // number of draws consumed
  advanceTo(n: number) {
    for (; this.i < n; this.i++) {
      for (let s = 0; s < N_SUITS; s++) {
        const c = this.cards[this.i * 4 + s];
        this.win[s][c]++;
        this.lastSeen[s][c] = this.i;
        const out = this.i - this.windowSize;
        if (out >= 0) this.win[s][this.cards[out * 4 + s]]--;
      }
    }
  }
  pick(strategy: StrategyId, suit: number, rng: Rng): number {
    const arr = this.win[suit];
    if (strategy === 'hot' || strategy === 'cold') {
      const target = strategy === 'hot' ? Math.max(...arr) : Math.min(...arr);
      const ties = arr.map((v, i) => (v === target ? i : -1)).filter((i) => i >= 0);
      return ties[Math.floor(rng() * ties.length)];
    }
    if (strategy === 'due') {
      const ls = this.lastSeen[suit];
      const oldest = Math.min(...ls);
      const ties = ls.map((v, i) => (v === oldest ? i : -1)).filter((i) => i >= 0);
      return ties[Math.floor(rng() * ties.length)];
    }
    return Math.floor(rng() * N_CARDS);
  }
}

export interface Recommendation {
  game: GameId;
  gameHe: string;
  picks: Picks;
  stake: number;
  draws: number;
  cost: number;
  evPerShekel: number;
  pAny: number;
  biased: boolean;
  row: EvRow;
}

/** Today's form: best EV inside the profile that fits today's allowance. Cards random, unless bias mode is active. */
export function recommend(opts: {
  profile: Profile; month: MonthMoney; budget: number; todayDay: number;
  biasCards?: (number | null)[] | null; promoFactor?: number; rng?: Rng; rules?: Rules;
}): Recommendation | null {
  const rules = opts.rules ?? RULES, rng = opts.rng ?? cryptoRng;
  const b = budgetState(opts.month, opts.budget);
  if (b.exhausted) return null;
  const allowance = dailyAllowance(b, opts.todayDay);
  const maxCost = Math.min(b.remaining, Math.max(allowance, 5));
  const best = bestForProfile(opts.profile, maxCost, rules, opts.promoFactor ?? 1);
  if (!best) return null;
  const stake = best.stake;
  // the EV of the chosen game at this stake (tax can make the large stakes worse; never go above the best row's stake)
  const k = rules.games[best.game].suits;
  const bias = opts.biasCards?.some((c) => c !== null) ? opts.biasCards : null;
  let suits: number[] | undefined;
  if (bias && k < 4) {
    const biasedSuits = bias.map((c, s) => (c !== null ? s : -1)).filter((s) => s >= 0);
    suits = [...biasedSuits, ...[0, 1, 2, 3].filter((s) => !biasedSuits.includes(s))].slice(0, k).sort();
  }
  const picks = picksFrom(best.game, (s) => (bias && bias[s] !== null ? (bias[s] as number) : Math.floor(rng() * N_CARDS)), rng, rules, suits);
  const ev = evForTicket({ game: best.game, picks, stake }, rules, opts.promoFactor ?? 1);
  return { game: best.game, gameHe: rules.games[best.game].he, picks, stake, draws: 1, cost: stake, evPerShekel: ev.ev, pAny: ev.pAny, biased: !!bias, row: best };
}

// ---------- simulator ----------
export interface SimSeries { id: StrategyId; he: string; game: GameId; points: number[]; spent: number; won: number; tickets: number; wins: number }

/** Backtest over the archive: one ticket per day on the first draw of the day, same monthly budget for all strategies.
 *  Card strategies play צ'אנס 4 at 5 ₪; the EV engine plays the best form of the profile at 5 ₪ with random cards. */
export function simulate(opts: {
  cards: ArrayLike<number>; dayOfDraw: ArrayLike<number>; monthOfDay: ArrayLike<number>;
  budget: number; profile: Profile; stake?: number; seed?: number; points?: number; rules?: Rules;
}): { series: SimSeries[]; days: number } {
  const rules = opts.rules ?? RULES;
  const stake = opts.stake ?? 5;
  const n = opts.cards.length / 4;
  const engineGame = bestForProfile(opts.profile, stake, rules)?.game ?? 'c3';
  const ids: StrategyId[] = ['hot', 'cold', 'due', 'random', 'engine'];
  const hist = new History(opts.cards);
  const rngs = ids.map((_, i) => seededRng((opts.seed ?? 7) * 101 + i));
  const st = ids.map((id) => ({ id, he: STRATEGIES[id].he, game: (id === 'engine' ? engineGame : 'c4') as GameId, points: [] as number[], spent: 0, won: 0, tickets: 0, wins: 0, monthSpent: 0 }));
  let lastDay = -1, lastMonth = -1, days = 0;
  const firstDrawIdx: number[] = [];
  for (let i = 0; i < n; i++) if (opts.dayOfDraw[i] !== lastDay) { firstDrawIdx.push(i); lastDay = opts.dayOfDraw[i]; }
  const every = Math.max(1, Math.floor(firstDrawIdx.length / (opts.points ?? 240)));
  firstDrawIdx.forEach((i, di) => {
    if (i < 50) return; // need history for hot/cold
    hist.advanceTo(i);
    const month = opts.monthOfDay[opts.dayOfDraw[i]];
    if (month !== lastMonth) { st.forEach((s) => (s.monthSpent = 0)); lastMonth = month; }
    const drawn = [0, 1, 2, 3].map((s) => opts.cards[i * 4 + s]);
    days++;
    st.forEach((s, k) => {
      if (s.monthSpent + stake > opts.budget) return;
      const rng = rngs[k];
      const picks = picksFrom(s.game, (suit) => hist.pick(s.id === 'engine' ? 'random' : s.id, suit, rng), rng, rules);
      const pr = ticketPrize({ game: s.game, picks, stake }, drawn, rules);
      s.spent += stake; s.monthSpent += stake; s.won += pr.net; s.tickets++;
      if (pr.net > 0) s.wins++;
    });
    if (di % every === 0 || di === firstDrawIdx.length - 1) st.forEach((s) => s.points.push(Math.round(s.won - s.spent)));
  });
  return { series: st.map(({ monthSpent: _m, ...s }) => s), days };
}

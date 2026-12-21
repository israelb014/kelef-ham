// Budget and profit lock. Spending counts in the month the ticket was saved; prizes in the month of the draw.
import { daysInMonth } from './time';

export interface MonthMoney { month: string; spent: number; won: number; expected: number }

export interface BudgetState {
  month: string;
  budget: number;
  spent: number;
  won: number;
  net: number;       // won - spent
  locked: number;    // 50% of a positive net
  remaining: number; // what may still be spent this month
  usedPct: number;   // for the ring, 0..1
  exhausted: boolean;
}

export const LOCK_SHARE = 0.5;
export const MIN_STAKE = 5;

/** Prizes flow back into the budget, except the locked half of the month's profit. */
export function budgetState(m: MonthMoney, budget: number): BudgetState {
  const net = m.won - m.spent;
  const locked = net > 0 ? round2(net * LOCK_SHARE) : 0;
  const remaining = Math.max(0, round2(budget - m.spent + m.won - locked));
  const pool = budget + m.won - locked;
  return {
    month: m.month, budget, spent: m.spent, won: m.won, net: round2(net), locked, remaining,
    usedPct: pool > 0 ? Math.min(1, m.spent / pool) : 1,
    exhausted: remaining < MIN_STAKE,
  };
}

/** How much the recommendation may spend today: the remaining budget spread over the days left (today included). */
export function dailyAllowance(b: BudgetState, todayDay: number): number {
  const left = daysInMonth(b.month) - todayDay + 1;
  return b.remaining / Math.max(1, left);
}

/** Largest stake from the list that fits the allowance; at least the minimum stake if the budget still allows it. */
export function pickStake(stakes: number[], allowance: number, remaining: number): number | null {
  if (remaining < MIN_STAKE) return null;
  const fit = stakes.filter((s) => s <= Math.max(allowance, MIN_STAKE) && s <= remaining);
  return fit.length ? Math.max(...fit) : null;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

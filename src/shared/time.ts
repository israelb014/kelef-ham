// Israel time helpers (DST-aware through Intl) and the draw schedule from rules.json.
import { RULES, type Rules } from './rules';

export const TZ = 'Asia/Jerusalem';
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short' });
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export interface IlParts { y: number; m: number; d: number; hh: number; mm: number; ss: number; wd: number; date: string; hm: string; month: string }

export function ilParts(t: number | Date = Date.now()): IlParts {
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(new Date(t))) p[x.type] = x.value;
  const y = +p.year, m = +p.month, d = +p.day, hh = +p.hour % 24, mm = +p.minute, ss = +p.second;
  const date = `${p.year}-${p.month}-${p.day}`;
  return { y, m, d, hh, mm, ss, wd: WD[p.weekday], date, hm: `${String(hh).padStart(2, '0')}:${p.minute}`, month: `${p.year}-${p.month}` };
}

/** Epoch ms of an Israel wall-clock time. */
export function ilToUtc(date: string, hm: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = hm.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm) - 2 * 3600e3;
  for (let t = guess, i = 0; i < 3; i++) {
    const p = ilParts(t);
    const diff = Date.UTC(y, m - 1, d, hh, mm) - Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm);
    if (diff === 0) return t;
    t += diff;
    if (i === 2) return t;
  }
  return guess;
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}
export function weekday(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export interface Slot { date: string; hm: string; at: number }

/** Scheduled draw slots (sale-close times) strictly after `after` (epoch ms). */
export function slotsAfter(after: number, count: number, rules: Rules = RULES): Slot[] {
  const out: Slot[] = [];
  let date = ilParts(after).date;
  for (let guard = 0; out.length < count && guard < 60; guard++, date = addDays(date, 1)) {
    for (const hm of rules.schedule.byWeekday[String(weekday(date))] ?? []) {
      const at = ilToUtc(date, hm);
      if (at > after) { out.push({ date, hm, at }); if (out.length >= count) break; }
    }
  }
  return out;
}

/** Number of scheduled slots in (a, b]. */
export function slotsBetween(a: number, b: number, rules: Rules = RULES): number {
  let n = 0;
  for (const s of slotsAfter(a, 200, rules)) { if (s.at <= b) n++; else break; }
  return n;
}

/** Next draw number and time, from the last known draw (number + time) and the schedule.
 *  Draws whose slot already passed but whose result is not in yet still count. */
export function nextDraw(last: { no: number; date: string; time: string | null }, now = Date.now(), rules: Rules = RULES) {
  const lastAt = ilToUtc(last.date, last.time ?? (rules.schedule.byWeekday[String(weekday(last.date))]?.slice(-1)[0] ?? '23:59'));
  const passed = slotsBetween(lastAt, now, rules);
  const next = slotsAfter(now, 1, rules)[0];
  return { no: last.no + passed + 1, ...next };
}

export const daysInMonth = (month: string) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };

const HE_DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
export function heSlot(s: { date: string; hm: string }, now = Date.now()): string {
  const today = ilParts(now).date;
  const day = s.date === today ? 'היום' : s.date === addDays(today, 1) ? 'מחר' : `ביום ${HE_DAYS[weekday(s.date)]}`;
  return `${day} ב-${s.hm}`;
}

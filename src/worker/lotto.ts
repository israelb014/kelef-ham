// Lotto part of the Worker: draws (1 row each in D1), the next jackpot (written only when it changes),
// ticket checks, the jackpot alert, the daily Lotto form and the weekly rules/tax check.
import { type AppEnv, fetchText, getMeta, setMeta, push, fmtMoney } from './common';
import { parseLottoDrawPage, parseLottoNext, lottoRulesFingerprintSource, parsePaisTax, type LottoDraw, type LottoNext } from '../shared/lotto-parse';
import { LOTTO, lottoEv, lottoEvTable, lottoPrize, ticketCost, validateLotto, formHe, randomTicket, cryptoRng, popularity, TIER_P, NEUTRAL_TICKET, type LottoTicket, type LottoModel } from '../shared/lotto';
import type { LottoManifest } from '../shared/lotto-archive';
import { TAX } from '../shared/rules';
import { sha256 } from '../shared/parse';
import { ilParts } from '../shared/time';
import { checkLotto, shadowPicksFor } from './shadow';

export interface LottoNextState extends LottoNext { checkedAt: string; alertedNo?: number }
interface LottoRow { no: number; date: string; time: string | null; nums: string; strong: number; first: number | null; second: number | null; reg: string | null; dbl: string | null; paid: number | null }
const rowDraw = (r: LottoRow): LottoDraw => {
  const d: LottoDraw = { no: r.no, date: r.date, time: r.time, nums: r.nums.split('.').map(Number), strong: r.strong };
  if (r.first !== null) d.first = r.first;
  if (r.second !== null) d.second = r.second;
  if (r.reg) d.reg = JSON.parse(r.reg);
  if (r.dbl) d.dbl = JSON.parse(r.dbl);
  if (r.paid !== null) d.paid = r.paid;
  if (d.reg) { d.w1 = d.reg[0].w; d.w1d = d.dbl?.[0].w; }
  return d;
};

/** Manifest of the static Lotto archive (GitHub Pages), with the model and the fairness result built from it. */
export async function getLottoManifest(env: AppEnv): Promise<LottoManifest> {
  const r = await fetch(`${env.ARCHIVE_URL}lotto/manifest.json`, { cf: { cacheTtl: 600, cacheEverything: true } } as RequestInit);
  if (!r.ok) throw new Error(`lotto manifest → HTTP ${r.status}`);
  return r.json();
}

export async function recentLotto(env: AppEnv, limit = 500): Promise<LottoDraw[]> {
  const { results } = await env.DB.prepare('SELECT * FROM lotto_draws ORDER BY date DESC, no DESC LIMIT ?').bind(limit).all<LottoRow>();
  return results.map(rowDraw);
}

export async function lastLotto(env: AppEnv, m?: LottoManifest): Promise<LottoDraw> {
  const row = await env.DB.prepare('SELECT * FROM lotto_draws ORDER BY date DESC, no DESC LIMIT 1').first<LottoRow>();
  const man = m ?? (await getLottoManifest(env));
  if (row && row.no >= man.lastNo) return rowDraw(row);
  return man.tail[0];
}

async function insertLotto(env: AppEnv, d: LottoDraw, source: string) {
  await env.DB.prepare('INSERT OR IGNORE INTO lotto_draws (no, date, time, nums, strong, first, second, reg, dbl, paid, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(d.no, d.date, d.time, d.nums.join('.'), d.strong, d.first ?? null, d.second ?? null, d.reg ? JSON.stringify(d.reg) : null, d.dbl ? JSON.stringify(d.dbl) : null, d.paid ?? null, source).run();
}

export const lottoText = (d: Pick<LottoDraw, 'nums' | 'strong'>) => `${d.nums.join(' ')} | חזק ${d.strong}`;
const tierHe = (tier: number) => LOTTO.tiers[tier - 1]?.he ?? '';

/** Every cron run: latest results + the next jackpot from the Lotto page (one fetch; a second only for a missed draw). */
export async function jobLotto(env: AppEnv, opts: { quiet?: boolean; alertJackpot?: number | null } = {}) {
  const html = await fetchText(LOTTO.source.results);
  const latest = parseLottoDrawPage(html);
  const next = parseLottoNext(html);
  const m = await getLottoManifest(env);
  const last = await lastLotto(env, m);
  const added: number[] = [];
  if (latest.no > last.no) {
    // the draw's own page also has the announced first/second prize (the home page does not)
    const fresh: LottoDraw[] = [];
    for (let no = last.no + 1; no <= latest.no; no++) fresh.push(parseLottoDrawPage(await fetchText(`${LOTTO.source.drawPage}${no}`)));
    for (const d of fresh) {
      if (!d.reg) break; // results without the prize table yet: wait for the next run
      await insertLotto(env, d, 'pais');
      added.push(d.no);
      const results = await checkLottoTickets(env, d);
      const shadow = await checkLotto(env, d);
      if (!opts.quiet) await pushLottoDraw(env, d, results, shadow);
    }
  }
  const nextState = await updateNext(env, next, m.model, opts.alertJackpot ?? null, !!opts.quiet);
  return { added, next: nextState };
}

/** Saved only when the number or a prize changes. The jackpot alert rides on the same write. */
async function updateNext(env: AppEnv, next: LottoNext, model: LottoModel, alertJackpot: number | null, quiet: boolean) {
  const cur = await getMeta<LottoNextState | null>(env, 'lotto_next', null);
  const same = cur && cur.no === next.no && cur.first === next.first && cur.second === next.second && cur.closes === next.closes;
  if (same) return cur;
  const state: LottoNextState = { ...next, checkedAt: new Date().toISOString(), alertedNo: cur?.alertedNo };
  if (!quiet && state.alertedNo !== next.no && jackpotWorthIt(next, model, alertJackpot)) {
    const ev = lottoEv(sampleTicket(false), { first: next.first, second: next.second }, model);
    const ok = await push(env, 'jackpot', {
      title: `💰 לוטו – הקופה עלתה ל-${fmtMoney(next.first)}`,
      message: [
        `הגרלה ${next.no}${next.closes ? ` · המכירה נסגרת ${next.closes.slice(8, 10)}/${next.closes.slice(5, 7)} ב-${next.closes.slice(11)}` : ''}`,
        `דאבל לוטו: עד ${fmtMoney(next.firstDouble)}`,
        `החזר צפוי אחרי מס: ${(ev.ev * 100).toFixed(1)}% לכל ₪ (טווח ${(ev.evLo * 100).toFixed(0)}–${(ev.evHi * 100).toFixed(0)}%)`,
        `מעריכים ${ev.sharers.expected.toFixed(2)} זוכים נוספים בפרס הראשון, אם תזכה.`,
        'הסיכוי לזכות לא משתנה – רק גודל הפרס.',
      ].join('\n'),
      priority: 4, tags: ['moneybag'],
    });
    if (ok) state.alertedNo = next.no;
  }
  await setMeta(env, 'lotto_next', state);
  return state;
}

/** Default: the EV per ₪ is in the top quarter of the last year (model.alertEv). Or a fixed jackpot from settings. */
export function jackpotWorthIt(next: Pick<LottoNext, 'first' | 'second'>, model: LottoModel, alertJackpot: number | null): boolean {
  if (alertJackpot) return next.first >= alertJackpot;
  if (!model.alertEv) return false;
  return lottoEv(sampleTicket(false), { first: next.first, second: next.second }, model).ev >= model.alertEv;
}
const sampleTicket = (double: boolean): LottoTicket => ({ ...NEUTRAL_TICKET, double });

async function pushLottoDraw(env: AppEnv, d: LottoDraw, results: { ticket: number; net: number }[], shadow: string | null) {
  const t = results.length ? `נבדקו ${results.length} טפסי לוטו. ${results.some((r) => r.net > 0) ? 'יש זכייה!' : 'בלי זכייה.'}` : 'אין טפסי לוטו להגרלה הזאת.';
  const jackpot = (d.reg?.[0].w ?? 0) + (d.dbl?.[0].w ?? 0);
  await push(env, 'lotto-draw', { title: `לוטו ${d.no} – ${lottoText(d)}`, message: `${d.date.split('-').reverse().join('/')}\n${jackpot ? `בפרס הראשון זכו ${jackpot}.` : 'אין זוכה בפרס הראשון – הקופה עוברת להגרלה הבאה.'}\n${t}${shadow ? `\n${shadow}` : ''}`, priority: 2 });
}

interface TicketRow { id: number; picks: string; draws: number; first_no: number; cost: number }
async function checkLottoTickets(env: AppEnv, d: LottoDraw) {
  const { results: tickets } = await env.DB.prepare("SELECT id, picks, draws, first_no, cost FROM tickets WHERE lottery = 'lotto' AND first_no <= ?1 AND first_no + draws > ?1 AND id NOT IN (SELECT ticket_id FROM ticket_results WHERE draw_no = ?1)").bind(d.no).all<TicketRow>();
  const out: { ticket: number; net: number }[] = [];
  for (const row of tickets) {
    const t = JSON.parse(row.picks) as LottoTicket;
    const pr = lottoPrize(t, d);
    const best = pr.tiers.length ? Math.min(...pr.tiers.map((x) => x.tier)) : 0;
    await env.DB.prepare('INSERT OR IGNORE INTO ticket_results (ticket_id, draw_no, draw_date, month, hits, gross, net, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(row.id, d.no, d.date, d.date.slice(0, 7), best, pr.gross, pr.net, new Date().toISOString()).run();
    out.push({ ticket: row.id, net: pr.net });
    if (pr.gross > 0) {
      await push(env, 'win', {
        title: '🎉 קלף חם – זכית בלוטו!',
        message: [
          `לוטו ${d.no}: ${lottoText(d)}`,
          `טופס #${row.id} (${formHe(t)})`,
          ...pr.tiers.map((x) => `${tierHe(x.tier)}${x.count > 1 ? ` ×${x.count}` : ''}: ${fmtMoney(x.amount)} · ${x.winners.toLocaleString('he-IL')} זוכים במדרגה`),
          `סה"כ ברוטו ${fmtMoney(pr.gross)} · נטו אחרי מס ${fmtMoney(pr.net)}`,
        ].join('\n'),
        priority: 4, tags: ['tada'],
      });
    }
  }
  return out;
}

// ---------- the daily Lotto form ----------
export interface LottoRec { date: string; drawNo: number; ticket: LottoTicket; he: string; cost: number; ev: number; evLo: number; evHi: number; pop: number[]; sharers: number; jackpot: number }

/** Only on a draw day (sales close today), only if it fits the shared budget. Stored so the push and the app agree. */
export async function lottoRec(env: AppEnv, o: { remaining: number; profile: 'small' | 'big'; create: boolean }): Promise<{ rec: LottoRec | null; reason?: string }> {
  const now = ilParts();
  const next = await getMeta<LottoNextState | null>(env, 'lotto_next', null);
  if (!next?.closes || next.closes.slice(0, 10) !== now.date) return { rec: null, reason: 'היום אין הגרלת לוטו.' };
  const key = `lrec:${now.date}`;
  const stored = await getMeta<LottoRec | null>(env, key, null);
  if (stored && stored.cost <= o.remaining) return { rec: stored };
  if (!o.create) return { rec: null };
  const double = o.profile === 'big';
  const cost = ticketCost({ form: 'regular', double, tables: [{ nums: [], strong: [] }, { nums: [], strong: [] }] });
  if (cost > o.remaining) return { rec: null, reason: 'אין מספיק תקציב לטופס לוטו היום.' };
  const m = await getLottoManifest(env);
  const fresh = randomTicket('regular', double, 2, cryptoRng, true);
  // the same numbers as this draw's shadow (same form), so buying the morning form marks it "שיחקתי בו"
  const ticket = ((await shadowPicksFor(env, 'lotto', next.no, fresh)) as LottoTicket | null) ?? fresh;
  const ev = lottoEv(ticket, { first: next.first, second: next.second }, m.model);
  const rec: LottoRec = { date: now.date, drawNo: next.no, ticket, he: formHe(ticket), cost: ev.cost, ev: ev.ev, evLo: ev.evLo, evHi: ev.evHi, pop: ticket.tables.map((tb) => popularity(tb.nums).score), sharers: ev.sharers.expected, jackpot: next.first };
  await setMeta(env, key, rec);
  return { rec };
}

export function lottoRecLines(r: LottoRec): string[] {
  return [
    `🎱 לוטו ${r.drawNo} · ${r.he} · ${r.cost} ₪ · קופה ${fmtMoney(r.jackpot)}`,
    ...r.ticket.tables.map((tb, i) => `  ${tb.nums.join(' ')} | חזק ${tb.strong.join(',')} (פופולריות ${r.pop[i]}/100)`),
    `  החזר צפוי אחרי מס: ${(r.ev * 100).toFixed(1)}% (${(r.evLo * 100).toFixed(0)}–${(r.evHi * 100).toFixed(0)}%)`,
    '  הסיכוי זהה. אם תזכה, סביר שתתחלק עם פחות אנשים.',
  ];
}

export async function createLottoTicket(env: AppEnv, t: LottoTicket, source: string, note: string | null) {
  const problem = validateLotto(t);
  if (problem) throw new Error(problem);
  const draws = Math.max(1, Math.min(10, Math.round(t.draws ?? 1)));
  const spec: LottoTicket = { form: t.form, double: !!t.double, tables: t.tables.map((tb) => ({ nums: [...tb.nums].sort((a, b) => a - b), strong: [...tb.strong].sort((a, b) => a - b) })) };
  const next = await getMeta<LottoNextState | null>(env, 'lotto_next', null);
  const m = await getLottoManifest(env);
  const last = await lastLotto(env, m);
  const firstNo = Math.max(next?.no ?? 0, last.no + 1);
  const cost = ticketCost({ ...spec, draws });
  const ev = lottoEv(spec, { first: next?.first ?? LOTTO.prizes.first.base, second: next?.second ?? LOTTO.prizes.second.base }, m.model).ev;
  const price = spec.double ? LOTTO.forms.double.price : LOTTO.forms.regular.price;
  const now = ilParts();
  const r = await env.DB.prepare("INSERT INTO tickets (created_at, month, game, picks, stake, draws, first_no, cost, ev, source, note, lottery) VALUES (?, ?, 'lotto', ?, ?, ?, ?, ?, ?, ?, ?, 'lotto') RETURNING id")
    .bind(new Date().toISOString(), now.month, JSON.stringify(spec), price, draws, firstNo, cost, ev, source, note).first<{ id: number }>();
  return { id: r!.id, first_no: firstNo, cost, ev };
}

// ---------- weekly: rules page and tax constants ----------
export async function jobLottoRules(env: AppEnv, force = false) {
  const fp = await sha256(lottoRulesFingerprintSource(await fetchText(LOTTO.source.howToPlay)));
  const tax = parsePaisTax(await fetchText(TAX.source.payer));
  const taxDiff = !tax ? ['לא נמצאו נתוני המס בעמוד'] : ([['exempt', 'תקרת הפטור'], ['rate', 'שיעור המס'], ['surtaxFrom', 'סף מס יסף'], ['surtaxRate', 'שיעור מס יסף']] as const)
    .filter(([k]) => Number(tax[k]) !== Number(TAX[k])).map(([k, he]) => `${he}: ${TAX[k]} → ${tax[k]}`);
  const state = await getMeta<{ fp: string; taxDiff: string[]; notified?: string } | null>(env, 'lotto_rules_check', null);
  const changed = fp !== LOTTO.fingerprint;
  const sig = `${fp}|${taxDiff.join(';')}`;
  const next = { fp, changed, taxDiff, checkedAt: new Date().toISOString(), notified: state?.notified };
  if ((changed || taxDiff.length) && (state?.notified !== sig || force)) {
    const lines = [changed ? `עמוד חוקי הלוטו השתנה מאז הבדיקה (${LOTTO.source.checkedAt}).` : '', taxDiff.length ? `חוקי המס על זכיות השתנו: ${taxDiff.join(' · ')}` : ''].filter(Boolean);
    const ok = await push(env, 'rules', { title: changed ? 'חוקי הלוטו השתנו' : 'חוקי המס על זכיות השתנו', message: `${lines.join('\n')}\nעד לעדכון rules-lotto.json / tax.json החישובים נשארים לפי הנתונים הקודמים.`, priority: 4, click: changed ? LOTTO.source.howToPlay : TAX.source.payer });
    if (ok) next.notified = sig;
  }
  if (!state || state.fp !== fp || JSON.stringify(state.taxDiff) !== JSON.stringify(taxDiff) || next.notified !== state.notified) await setMeta(env, 'lotto_rules_check', next);
  return next;
}

/** Deletes Lotto draws that the live static archive already contains. */
export async function pruneLotto(env: AppEnv) {
  const m = await getLottoManifest(env);
  const r = await env.DB.prepare('DELETE FROM lotto_draws WHERE date <= ? AND no <= ?').bind(m.lastDate, m.lastNo).run();
  return { deleted: r.meta.changes ?? 0, archiveLastNo: m.lastNo };
}

/** Public Lotto data for the apps. */
export async function lottoPublic(env: AppEnv) {
  const m = await getLottoManifest(env);
  const recent = await recentLotto(env, 60);
  const next = await getMeta<LottoNextState | null>(env, 'lotto_next', null);
  const jp = { first: next?.first ?? LOTTO.prizes.first.base, second: next?.second ?? LOTTO.prizes.second.base };
  const known = new Set(recent.map((d) => d.no));
  const draws = [...recent, ...m.tail.filter((d) => !known.has(d.no))].slice(0, 12);
  return {
    next, draws, total: m.total + recent.filter((d) => d.no > m.lastNo).length, detailed: m.detailed,
    model: m.model, bias: m.bias, evTable: lottoEvTable(jp, m.model), tierP: TIER_P,
    ev: { regular: lottoEv(sampleTicket(false), jp, m.model), double: lottoEv(sampleTicket(true), jp, m.model) },
  };
}

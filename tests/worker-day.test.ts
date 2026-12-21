// Runs the real Worker (every cron of a Lotto draw day and the morning after) against real SQLite and
// real pages saved as fixtures, and counts the D1 rows the Lotto part writes. Limit: fewer than 20 a day.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { sqliteD1, type WriteLog } from './helpers/sqlite-d1';
import worker, { type Env } from '../src/worker/index';

const fx = (f: string) => readFileSync(`tests/fixtures/${f}`, 'utf8');
const LOTTO_HOME = fx('lotto-home.html');
/** The page after draw 3997: same page, next numbers, the next draw is 3998 with a bigger jackpot. */
const AFTER_DRAW = LOTTO_HOME
  .replace(/lotteryId=3996/g, 'lotteryId=3997').replace('"identifier": "3996"', '"identifier": "3997"')
  .replace('2026-12-19T23:16:00', '2026-12-22T23:10:00')
  .replace('"value": "9, 15, 25, 26, 28, 35 | חזק: 1"', '"value": "3, 11, 19, 26, 33, 37 | חזק: 4"')
  .replace('"value": "3997" }', '"value": "3998" }')
  .replace('"value": "8,000,000 ₪" }', '"value": "21,000,000 ₪" }')
  .replace('22/12/2026 בשעה 22:45', '26/12/2026 בשעה 22:45');

let afterDraw = false;
const pushes: { title: string; message: string; actions?: { label: string; url: string }[]; priority?: number }[] = [];
const ARCHIVE = 'https://israelb014.github.io/kelef-ham/archive/';

function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  const ok = (body: string, type = 'text/html') => Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': type } }));
  if (url.startsWith('https://ntfy.sh')) { pushes.push(JSON.parse(String(init?.body))); return ok('{}', 'application/json'); }
  if (url === `${ARCHIVE}manifest.json`) return ok(readFileSync('archive/manifest.json', 'utf8'), 'application/json');
  if (url === `${ARCHIVE}lotto/manifest.json`) return ok(readFileSync('archive/lotto/manifest.json', 'utf8'), 'application/json');
  if (url === 'https://www.pais.co.il/lotto/') return ok(afterDraw ? AFTER_DRAW : LOTTO_HOME);
  if (url === 'https://www.pais.co.il/Lotto/CurrentLotto.aspx?lotteryId=3997') return ok(AFTER_DRAW); // the draw's own page
  if (url === 'https://www.pais.co.il/chance/' || url === 'https://www.pais.co.il/') return ok(fx('pais-chance.html'));
  if (url.includes('chance-how-to-play')) return ok(fx('pais-how-to-play.html'));
  if (url.includes('lotto-how-to-play')) return ok(fx('lotto-howto.html'));
  if (url.includes('info/tax.aspx')) return ok(fx('pais-tax.html'));
  return Promise.resolve(new Response('not mocked: ' + url, { status: 404 }));
}

const { d1, log } = sqliteD1();
const env: Env = { DB: d1, PERSONAL_CODE: 'TESTCODE', NTFY_TOPIC: 'test', PUBLIC_URL: 'https://w.test', WEB_URL: 'https://web.test', ARCHIVE_URL: ARCHIVE };
async function cron(cron: string) {
  const waits: Promise<unknown>[] = [];
  worker.scheduled({ cron, scheduledTime: Date.now() } as ScheduledController, env, { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {} } as unknown as ExecutionContext);
  await Promise.all(waits);
}
/** Israel time is UTC+2 in December. */
const at = (date: string, hh: number, mm: number) => { const [y, m, d] = date.split('-').map(Number); vi.setSystemTime(new Date(Date.UTC(y, m - 1, d, hh - 2, mm))); };

/** Rows written by the Lotto part (statements on Lotto tables/keys, Lotto pushes, Lotto tickets and tokens). */
function lottoRows(entries: WriteLog[]): number {
  let n = 0;
  for (const e of entries) {
    const a0 = String(e.args[0] ?? ''), a1 = String(e.args[1] ?? '');
    const lotto =
      /lotto_draws/.test(e.sql) ||
      (/INTO meta/.test(e.sql) && /^(lotto|lrec:|health:lotto)/.test(a0)) ||
      (/INTO push_log/.test(e.sql) && (/^(lotto-draw|jackpot)$/.test(a0) || (a0 === 'win' && a1.includes('לוטו')))) ||
      (/INTO buy_tokens/.test(e.sql) && a1.includes('"lotto"')) ||
      (/INTO tickets/.test(e.sql) && /'lotto'/.test(e.sql)) ||
      (/INTO ticket_results/.test(e.sql) && Number(e.args[1]) < 10000); // Lotto draw numbers are ~4000, Chance ~54000
    if (lotto) n += e.rows;
  }
  return n;
}
/** Rows written for shadow tickets (the table and its health key). */
const shadowRows = (entries: WriteLog[]) => entries.filter((e) => /\bshadow\b/.test(e.sql) && !/INTO meta/.test(e.sql)).reduce((s, e) => s + e.rows, 0);
const total = (entries: WriteLog[]) => entries.reduce((s, e) => s + e.rows, 0);

beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.stubGlobal('fetch', fakeFetch); });
afterAll(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('a Lotto draw day on the real Worker', () => {
  it('creates the schema, then Lotto adds fewer than 20 D1 writes a day', async () => {
    at('2026-12-21', 23, 10); // Monday night: first run creates the schema and fills the gaps (setup, not routine)
    await cron('10 * * * *');
    expect(pushes.some((p) => p.message.startsWith('קלף חם – המעבר הושלם'))).toBe(true);
    const setupEnd = log.length;

    // Tuesday = draw day. Every cron of the day.
    for (let hh = 0; hh <= 23; hh++) {
      at('2026-12-22', hh, 10); await cron('10 * * * *');
      if (hh === 9) {
        // the morning push (09:30) has both forms and three buttons; tap "קניתי ✓"
        at('2026-12-22', 9, 30); await cron('30 * * * *');
        const morning = pushes.find((p) => p.title === '🔥 קלף חם – טופס לוטו להיום');
        expect(morning, 'combined morning push').toBeTruthy();
        expect(morning!.message).toContain('🃏');
        expect(morning!.message).toContain('🎱 לוטו 3997');
        expect(morning!.message).toContain('הסיכוי זהה. אם תזכה, סביר שתתחלק עם פחות אנשים.');
        expect(morning!.actions!.map((a) => a.label)).toEqual(['קניתי ✓', "רק צ'אנס", 'רק לוטו']);
        const r = await worker.fetch(new Request(morning!.actions![0].url, { method: 'POST' }), env, {} as ExecutionContext);
        const body = (await r.json()) as { tickets: { lottery: string; first_no: number }[] };
        expect(body.tickets.map((t) => t.lottery)).toEqual(['chance', 'lotto']);
        expect(body.tickets[1].first_no).toBe(3997);
        // a second tap does not record twice
        const again = (await (await worker.fetch(new Request(morning!.actions![0].url, { method: 'POST' }), env, {} as ExecutionContext)).json()) as { already?: boolean };
        expect(again.already).toBe(true);
      } else { at('2026-12-22', hh, 30); await cron('30 * * * *'); }
    }
    const tuesday = log.slice(setupEnd);
    const tueEnd = log.length;

    // Wednesday morning: results of 3997 arrive, the jackpot rises to 21M (alert), the ticket is checked
    afterDraw = true;
    for (let hh = 0; hh <= 23; hh++) { at('2026-12-23', hh, 10); await cron('10 * * * *'); at('2026-12-23', hh, 30); await cron('30 * * * *'); }
    const wednesday = log.slice(tueEnd);

    const drawPush = pushes.find((p) => p.title.startsWith('לוטו 3997 – '));
    expect(drawPush?.title).toBe('לוטו 3997 – 3 11 19 26 33 37 | חזק 4');
    expect(drawPush?.priority).toBe(2);
    expect(pushes.some((p) => p.title.startsWith('💰 לוטו – הקופה עלתה ל-'))).toBe(true);
    const win = pushes.find((p) => p.title === '🎉 קלף חם – זכית בלוטו!');
    if (win) expect(win.message).toMatch(/נטו אחרי מס/);

    // shadow tickets: the Lotto draw's shadow was locked on Monday night, checked on Wednesday, and its line is in the push
    const lshadow = d1.prepare("SELECT * FROM shadow WHERE id = 'l:3997'");
    const ls = (await lshadow.first()) as { created_at: number; closes_at: number; checked_at: number | null; spec: string; cost: number } | null;
    expect(ls, 'Lotto shadow 3997').toBeTruthy();
    expect(ls!.created_at).toBeLessThan(ls!.closes_at);
    expect(ls!.created_at).toBe(Date.UTC(2026, 11, 21, 21, 10));
    expect(ls!.checked_at).not.toBeNull();
    expect(drawPush!.message).toMatch(/\nטופס הצל: (.+ – לא זכה \(−\d+ ₪\)|זכה .+ ₪ \([+−].+ ₪ נטו\))$/);
    // the morning form reused the shadow's numbers, so the bought Lotto ticket is the shadow ("שיחקתי בו")
    const bought = (await d1.prepare("SELECT picks FROM tickets WHERE lottery = 'lotto'").first()) as { picks: string };
    expect(JSON.parse(bought.picks).tables).toEqual(JSON.parse(ls!.spec).tables);
    expect(pushes.some((p) => p.title.startsWith('👻'))).toBe(false); // a big shadow win only when not played
    // Chance: every draw of Tuesday had its shadow before its sale closed
    const cs = (await d1.prepare("SELECT draw_date, draw_time, closes_at, created_at FROM shadow WHERE lottery = 'chance' AND draw_date = '2026-12-22' ORDER BY closes_at").all()).results as { draw_time: string; closes_at: number; created_at: number }[];
    expect(cs.map((r) => r.draw_time)).toEqual(['09:00', '11:00', '13:00', '15:00', '17:00', '19:00', '21:00']);
    for (const r of cs) expect(r.created_at).toBeLessThan(r.closes_at);
    expect(await d1.prepare("SELECT COUNT(*) AS n FROM shadow WHERE lottery = 'lotto'").first()).toEqual({ n: 2 }); // 3997 + 3998
    const summary = pushes.filter((p) => p.title === 'קלף חם – סיכום היום').at(-1);
    expect(summary?.message).toMatch(/\nטופס הצל היום: \d+ טפסים, נטו [+−].+ ₪\. מצטבר: [+−].+ ₪$/);
    const sTue = shadowRows(tuesday), sWed = shadowRows(wednesday);
    expect(sTue).toBeGreaterThanOrEqual(7);
    expect(sTue).toBeLessThanOrEqual(15);
    expect(sWed).toBeLessThanOrEqual(15);

    const tue = lottoRows(tuesday), wed = lottoRows(wednesday);
    mkdirSync('.tmp', { recursive: true });
    writeFileSync(".tmp/day-writes.txt", `D1 rows written – Tuesday: total ${total(tuesday)}, Lotto ${tue} · Wednesday: total ${total(wednesday)}, Lotto ${wed} · shadow rows: Tuesday ${sTue}, Wednesday ${sWed}\n${pushes.map((p) => p.title).join("\n")}\n`);
    expect(tue).toBeLessThan(20);
    expect(wed).toBeLessThan(20);
    expect(total(tuesday)).toBeLessThan(200);
  }, 60_000);
});

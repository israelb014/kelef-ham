// Realistic mock data for the "טופס צל" screenshot (scripts/shots.mjs --mock): both games, wins, losses,
// pending draws, an older part that sits in the static archive (plus one overlapping D1 row, to prove the dedupe),
// and a /api/me with real tickets – one of them identical to a shadow ("שיחקתי בו").
const DAY = 86400e3;
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const ilDate = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(t);

export function shadowMock(now = Date.now()) {
  seed = 7;
  const shadows = [];
  // Chance: 3 draws a day for 20 days, c3 at 10 ₪ (ev .62). The last 2 draws are still waiting.
  const times = ['10:00', '14:00', '21:00'];
  let no = 51230;
  for (let d = 19; d >= 0; d--) {
    const date = ilDate(now - d * DAY);
    for (const hm of times) {
      no++;
      const closesAt = Date.parse(`${date}T${hm}:00+02:00`) - 5 * 60e3;
      const suits = [0, 1, 2, 3].sort(() => rnd() - 0.5).slice(0, 3);
      const picks = [0, 1, 2, 3].map((s) => (suits.includes(s) ? [Math.floor(rnd() * 8)] : []));
      const r = rnd();
      const gross = r < 0.004 ? 5000 : r < 0.05 ? 500 : r < 0.2 ? 50 : 0;
      const net = gross >= 5000 ? 3750 : gross;
      shadows.push({ id: `c:${no}`, lottery: 'chance', drawNo: no, drawDate: date, drawTime: hm, closesAt, createdAt: closesAt - 3 * 3600e3,
        spec: { game: 'c3', picks, stake: 10, draws: 1 }, cost: 10, ev: 0.62, checkedAt: closesAt + 3600e3, hits: gross ? 3 : Math.floor(rnd() * 3), gross, net });
    }
  }
  shadows.slice(-2).forEach((s) => Object.assign(s, { checkedAt: null, hits: null, gross: null, net: null }));
  // a big win, so the ring and the chart move
  Object.assign(shadows[20], { gross: 5000, net: 3750, hits: 3, checkedAt: shadows[20].closesAt + 3600e3 });
  // Lotto: Tuesday + Saturday draws, 2 regular tables (11.6 ₪, ev .55). The next draw is waiting.
  let lno = 3870;
  for (let d = 24; d >= 0; d--) {
    const t = now - d * DAY, wd = new Date(t).getUTCDay();
    if (wd !== 2 && wd !== 6) continue;
    lno++;
    const date = ilDate(t), closesAt = Date.parse(`${date}T20:00:00+02:00`);
    const tables = [0, 1].map(() => { const s = new Set(); while (s.size < 6) s.add(1 + Math.floor(rnd() * 37)); return { nums: [...s].sort((a, b) => a - b), strong: [1 + Math.floor(rnd() * 7)] }; });
    const r = rnd(), gross = r < 0.25 ? 15 : r < 0.32 ? 63 : 0;
    shadows.push({ id: `l:${lno}`, lottery: 'lotto', drawNo: lno, drawDate: date, drawTime: '22:30', closesAt, createdAt: closesAt - 6 * 3600e3,
      spec: { form: 'regular', double: false, tables }, cost: 11.6, ev: 0.55, checkedAt: closesAt + 4 * 3600e3, hits: gross ? (gross === 15 ? 8 : 7) : 0, gross, net: gross });
  }
  const lastL = shadows[shadows.length - 1];
  Object.assign(lastL, { checkedAt: null, hits: null, gross: null, net: null });

  // archive: everything before 10 days ago; D1 keeps the rest + one row that is already in the archive
  const until = ilDate(now - 10 * DAY), rolledAt = now - 9 * DAY;
  const archived = shadows.filter((s) => s.checkedAt !== null && s.drawDate < until && s.checkedAt <= rolledAt);
  const ids = new Set(archived.map((s) => s.id));
  const recent = [...shadows.filter((s) => !ids.has(s.id)), archived[archived.length - 1]].sort((a, b) => b.closesAt - a.closesAt);
  const year = Number(until.slice(0, 4));
  const manifest = { version: 1, until, rolledAt, total: archived.length, years: [{ year, file: `${year}.json`, n: archived.length }], totals: {} };

  // real tickets: two Chance tickets (one identical to a shadow) and one Lotto ticket identical to a shadow
  const cPlay = shadows.find((s) => s.lottery === 'chance' && s.checkedAt && s.gross === 50 && !ids.has(s.id));
  const cOther = shadows.find((s) => s.lottery === 'chance' && s.checkedAt && s.gross === 0 && s.drawDate > until);
  const lPlay = shadows.filter((s) => s.lottery === 'lotto' && s.checkedAt).at(-1);
  const ticket = (id, s, extra) => ({ id, lottery: s.lottery, created_at: new Date(s.createdAt).toISOString(), month: s.drawDate.slice(0, 7), first_no: s.drawNo, draws: 1, cost: s.cost, ev: s.ev, source: 'generator', note: null, ...extra });
  const tickets = [
    ticket(901, cPlay, { game: 'c3', picks: cPlay.spec.picks, stake: 10 }),
    ticket(902, cOther, { game: 'c4', picks: [[1], [2], [3], [4]], stake: 5, cost: 5 }),
    ticket(903, lPlay, { lottery: 'lotto', game: 'lotto', picks: lPlay.spec, stake: 0 }),
  ];
  const results = [
    { ticket_id: 901, draw_no: cPlay.drawNo, draw_date: cPlay.drawDate, hits: 3, gross: 50, net: 50 },
    { ticket_id: 902, draw_no: cOther.drawNo, draw_date: cOther.drawDate, hits: 1, gross: 0, net: 0 },
    { ticket_id: 903, draw_no: lPlay.drawNo, draw_date: lPlay.drawDate, hits: lPlay.hits, gross: lPlay.gross, net: lPlay.net },
  ];
  const me = { settings: { budget: 300, profile: 'small' }, months: [], budget: null, rec: null, tickets, results, lastNo: no };
  return { recent: { shadows: recent, archive: { until, rolledAt } }, manifest, yearFile: { year, shadows: archived }, me };
}

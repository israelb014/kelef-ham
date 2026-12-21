// Lotto parsers: the official CSV archive, a draw page (CurrentLotto.aspx?lotteryId=N) and the Lotto home page.
// Pages carry a schema.org JSON-LD block with the numbers and the full prize table, plus visible text with the
// announced first/second prize of that draw. The home page also carries the next draw and its jackpot.

export interface TierRow { w: number; a: number } // winners, amount per winner (₪)
export interface LottoDraw {
  no: number;
  date: string;          // YYYY-MM-DD
  time: string | null;   // HH:MM
  nums: number[];        // 6, ascending
  strong: number;        // 1..7 (before draw 2234: the "additional" number)
  first?: number;        // announced first prize (regular)
  second?: number;       // announced second prize (regular)
  reg?: TierRow[];       // 8 tiers, regular form
  dbl?: TierRow[];       // 8 tiers, double form
  paid?: number;         // total prizes paid
  w1?: number;           // first-prize winners regular (CSV)
  w1d?: number;          // first-prize winners double (CSV)
}
export interface LottoNext { no: number; first: number; firstDouble: number; second: number; secondDouble: number; closes: string | null }

const num = (s: string) => Number(s.replace(/[^\d.]/g, ''));
const dmyToIso = (d: string) => {
  const m = d.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) throw new Error(`bad date "${d}"`);
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
};

/** lotto_resultsDownload.aspx: "הגרלה,תאריך,1..6,המספר החזק/נוסף,מספר_זוכים_לוטו,מספר_זוכים_דאבל_לוטו", newest first. */
export function parseLottoCsv(text: string, stopAtNo?: number): LottoDraw[] {
  const out: LottoDraw[] = [];
  for (const line of text.split(/\r?\n/).slice(1)) {
    const f = line.split(',');
    if (f.length < 9 || !/^\d+$/.test(f[0].trim())) continue;
    const no = Number(f[0]);
    if (stopAtNo !== undefined && no <= stopAtNo) break;
    const d: LottoDraw = { no, date: dmyToIso(f[1]), time: null, nums: f.slice(2, 8).map(Number).sort((a, b) => a - b), strong: Number(f[8]) };
    if (f[9]?.trim()) d.w1 = Number(f[9]);
    if (f[10]?.trim()) d.w1d = Number(f[10]);
    out.push(d);
  }
  return out;
}

function ldProps(html: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const x of html.matchAll(/"name":\s*"([^"]+)",\s*"value":\s*"([^"]*)"/g)) if (!m.has(x[1])) m.set(x[1], x[2]);
  return m;
}
const TIER_KEYS = ['6 + חזק', '6 ניחושים', '5 + חזק', '5 ניחושים', '4 + חזק', '4 ניחושים', '3 + חזק', '3 ניחושים'];
function tiers(p: Map<string, string>, prefix: string): TierRow[] | undefined {
  const rows: TierRow[] = [];
  for (const k of TIER_KEYS) {
    const v = p.get(`${prefix}: ${k}`);
    const m = v?.match(/([\d,]+)\s*זוכים\s*\|\s*([\d,.]+)\s*₪/);
    if (!m) return undefined;
    rows.push({ w: num(m[1]), a: num(m[2]) });
  }
  return rows;
}

/** A draw page, or the Lotto home page (which shows the latest draw). */
export function parseLottoDrawPage(html: string): LottoDraw {
  const ev = html.match(/"@type":\s*"Event",[\s\S]*?"identifier":\s*"(\d+)"[\s\S]*?"startDate":\s*"(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  if (!ev) throw new Error('lotto: draw event not found');
  const p = ldProps(html);
  const nm = p.get('מספרים זוכים לוטו')?.match(/^([\d,\s]+)\|\s*חזק:\s*(\d+)/);
  if (!nm) throw new Error('lotto: numbers not found');
  const nums = nm[1].split(',').map((s) => Number(s.trim())).filter((n) => n > 0).sort((a, b) => a - b);
  if (nums.length !== 6) throw new Error(`lotto: ${nums.length} numbers`);
  const d: LottoDraw = { no: Number(ev[1]), date: ev[2], time: ev[3], nums, strong: Number(nm[2]) };
  const reg = tiers(p, 'לוטו'), dbl = tiers(p, 'דאבל לוטו');
  if (reg) d.reg = reg;
  if (dbl) d.dbl = dbl;
  const paid = p.get('סך כל הפרסים שחולקו');
  if (paid) d.paid = num(paid);
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|\s+/g, ' ');
  const f = text.match(/סכום הפרס הראשון בהגרלה זו עמד על\s*([\d,]+)\s*₪/);
  const s = text.match(/סכום הפרס השני בהגרלה זו עמד על\s*([\d,]+)\s*₪/);
  if (f) d.first = num(f[1]);
  if (s) d.second = num(s[1]);
  if (d.reg) { d.w1 = d.reg[0].w; d.w1d = d.dbl?.[0].w; }
  return d;
}

/** Lotto home page: the next draw, its first/second prize and sales close time. */
export function parseLottoNext(html: string): LottoNext {
  const p = ldProps(html);
  const no = Number(p.get('מספר הגרלה'));
  const first = num(p.get('פרס ראשון (לוטו)') ?? '');
  if (!no || !first) throw new Error('lotto: next draw not found');
  const close = p.get('סגירת מכירה')?.match(/(\d{1,2}\/\d{1,2}\/\d{4})\s*בשעה\s*(\d{1,2}:\d{2})/);
  return {
    no,
    first,
    firstDouble: num(p.get('פרס ראשון (דאבל לוטו)') ?? '') || first * 2,
    second: num(p.get('פרס שני (לוטו)') ?? ''),
    secondDouble: num(p.get('פרס שני (דאבל לוטו)') ?? ''),
    closes: close ? `${dmyToIso(close[1])}T${close[2].padStart(5, '0')}` : null,
  };
}

/** Rolled over = nobody won the first prize (regular or double). */
export const rolledOver = (d: LottoDraw) => (d.w1 ?? d.reg?.[0].w ?? 0) + (d.w1d ?? d.dbl?.[0].w ?? 0) === 0;

/** Rules page fingerprint source: visible rules text + the systematic tables script (no countdown, no jackpot). */
export function lottoRulesFingerprintSource(html: string): string {
  const tables = html.match(/const shitatiMeta[\s\S]*?const hazakDataRows\s*=\s*\[[\s\S]*?\];/)?.[0] ?? '';
  const body = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/g, ' ').replace(/\s+/g, ' ');
  const a = body.indexOf('ככה זה עובד'), b = body.indexOf('הגרלות הפיס', a);
  return (a >= 0 ? body.slice(a, b > a ? b : undefined) : body).replace(/\d{1,2}\s*(ימים|שעות|דקות)/g, '') + tables.replace(/\s+/g, ' ');
}

/** pais.co.il/info/tax.aspx keeps the withholding constants in a script. */
export function parsePaisTax(html: string): { exempt: number; rate: number; surtaxFrom: number; surtaxRate: number; validFrom: string } | null {
  const g = (k: string) => html.match(new RegExp(`const ${k}\\s*=\\s*'?([\\d./]+)'?`))?.[1];
  const exempt = g('BASE_PTOR'), rate = g('TIKRA_VAL'), sf = g('PTOR_121B_VAL'), sr = g('PTOR_121B_TAX_VAL'), date = g('PTOR_DATE_VAL');
  if (!exempt || !rate) return null;
  return { exempt: Number(exempt), rate: Number(rate), surtaxFrom: Number(sf), surtaxRate: Number(sr), validFrom: date ? dmyToIso(date) : '' };
}

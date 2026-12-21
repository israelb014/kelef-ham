// Parsers for the official CSV archive, the pais.co.il results page and the paisresults.co.il backup page,
// plus the rules fingerprint and the promotion scanner.
import { cardIndex } from './rules';

export interface ParsedDraw {
  no: number;          // official draw number
  date: string;        // YYYY-MM-DD (Israel)
  time: string | null; // HH:MM (Israel) when known
  cards: number[];     // [♠,♥,♦,♣] 0..7
}

const dmyToIso = (d: string) => {
  const m = d.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) throw new Error(`bad date "${d}"`);
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
};

/** Official CSV (chance_resultsDownload.aspx): header "תאריך,הגרלה,תלתן,יהלום,לב,עלה,"; newest first.
 *  Pass `stopAtNo` to stop once a draw number <= it is reached (used by the Worker gap-fill). */
export function parseCsv(text: string, stopAtNo?: number): ParsedDraw[] {
  const out: ParsedDraw[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const f = lines[i].split(',');
    if (f.length < 6 || !/^\d/.test(f[0])) continue;
    const no = Number(f[1]);
    if (stopAtNo !== undefined && no <= stopAtNo) break;
    const [club, diamond, heart, spade] = f.slice(2, 6);
    out.push({ no, date: dmyToIso(f[0]), time: null, cards: [cardIndex(spade), cardIndex(heart), cardIndex(diamond), cardIndex(club)] });
  }
  return out;
}

const SUIT_HE: Record<string, number> = { 'עלה': 0, 'לב': 1, 'יהלום': 2, 'תלתן': 3 };

/** pais.co.il/chance/ – reads the schema.org JSON-LD event of the latest draw. */
export function parsePaisPage(html: string): { latest: ParsedDraw; next: { no: number; closesAt: string } | null } {
  const ev = html.match(/"@type":\s*"Event",\s*"@id":\s*"[^"]*#event-(\d+)"[\s\S]*?"startDate":\s*"(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})[\s\S]*?"description":\s*"([^"]*)"/);
  if (!ev) throw new Error('pais: draw event not found');
  const cards: (number | null)[] = [null, null, null, null];
  for (const m of ev[4].matchAll(/\[(עלה|לב|יהלום|תלתן)\s+(10|[789JQKA])\]/g)) cards[SUIT_HE[m[1]]] = cardIndex(m[2]);
  if (cards.some((c) => c === null)) throw new Error('pais: cards incomplete');
  const nx = html.match(/"@id":\s*"[^"]*#next-event",\s*"identifier":\s*"(\d+)"[\s\S]*?"startDate":\s*"([^"]+)"/);
  return {
    latest: { no: Number(ev[1]), date: ev[2], time: ev[3], cards: cards as number[] },
    next: nx ? { no: Number(nx[1]), closesAt: nx[2] } : null,
  };
}

/** paisresults.co.il/index.php?t=chance – several latest draws. Table columns ♣ ♦ ♥ ♠. */
export function parsePaisResults(html: string): ParsedDraw[] {
  const out: ParsedDraw[] = [];
  const re = /בהגרלה מספר:\s*(\d+)\s*מתאריך:\s*(\d{1,2}\/\d{1,2}\/\d{4})\s+(\d{1,2}:\d{2})[\s\S]*?<table[^>]*>([\s\S]*?)<\/table>/g;
  for (const m of html.matchAll(re)) {
    const rows = [...m[4].matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((r) => [...r[1].matchAll(/<td[^>]*>\s*([^<]*?)\s*<\/td>/g)].map((c) => c[1]));
    if (rows.length < 2) continue;
    const sym = rows[0], val = rows[1];
    const cards: (number | null)[] = [null, null, null, null];
    const map: Record<string, number> = { '♠': 0, '♥': 1, '♦': 2, '♣': 3 };
    sym.forEach((s, i) => { if (map[s] !== undefined && val[i]) cards[map[s]] = cardIndex(val[i]); });
    if (cards.some((c) => c === null)) continue;
    out.push({ no: Number(m[1]), date: dmyToIso(m[2]), time: m[3].padStart(5, '0'), cards: cards as number[] });
  }
  if (!out.length) throw new Error('paisresults: no draws found');
  return out;
}

// ---------- rules fingerprint ----------
function block(html: string, start: RegExp, endChar = '};'): string {
  const m = html.match(start);
  if (!m || m.index === undefined) return '';
  const i = m.index;
  const j = html.indexOf(endChar, i);
  return j > i ? html.slice(i, j + endChar.length) : '';
}
const textOf = (html: string) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');

/** The parts of the how-to-play page that define the rules: prize multipliers (two calculators), stake bar, draw schedule. */
export function rulesFingerprintSource(html: string): string {
  const prizes = block(html, /const sysConfig\s*=/);
  const game = block(html, /const GAME_DATA\s*=/);
  const text = textOf(html);
  const pick = (re: RegExp) => (text.match(re)?.[0] ?? '');
  const schedule = pick(/ימים א' - ה'[^]*?מוצאי שבת[^]*?\d{2}:\d{2}\s*,\s*\d{2}:\d{2}/);
  const stakes = pick(/בוחרים את סכום ההשתתפות:\s*[\d,\s₪או]+/);
  const draws = pick(/בוחרים את מספר ההגרלות:\s*[\d,\s או]+/);
  const parts = [prizes, game, schedule, stakes, draws].map((s) => s.replace(/\s+/g, ' ').trim());
  if (!prizes || !game || !schedule) throw new Error('rules page: expected sections not found');
  return parts.join('\n');
}

export async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function rulesFingerprint(html: string): Promise<string> {
  return sha256(rulesFingerprintSource(html));
}

/** Prize multipliers as published in the page's systematic calculator, for a direct comparison with rules.json. */
export function pagePrizeTable(html: string): Record<string, Record<string, number>> {
  const src = block(html, /const sysConfig\s*=/);
  const out: Record<string, Record<string, number>> = {};
  const ids: Record<string, string> = { c1: 'c1', c2: 'c2', c3: 'c3', c4: 'c4', rav: 'rav' };
  for (const m of src.matchAll(/(c1|c2|c3|c4|rav):\s*\{[\s\S]*?prizes:\s*\[([\s\S]*?)\]/g)) {
    const p: Record<string, number> = {};
    for (const x of m[2].matchAll(/hits:\s*(\d+),\s*multiplier:\s*([\d.]+)/g)) p[x[1]] = Number(x[2]);
    out[ids[m[1]]] = p;
  }
  return out;
}

// ---------- promotions ----------
export interface Promo { id: string; text: string; factor: number }

const PROMO_WORDS = /(מבצע|כפול|כפולה|בונוס|פי\s?שניים|פרס כפול|זכייה כפולה|הגרלה מיוחדת|מוגדל|מוגדלים|הטבה)/;
// sentences that are always on the chance pages and are not promotions
const STATIC_SENTENCES = [/סכום ההשקעה כפול/, /מכפילי/, /מכפילי פרסים/, /מכפלה של סכום/, /מכפיל בין הצירופים/, /הטבות למנויים/, /הטבות למנויי/, /עולם ההטבות/, /מנוי פיס/, /חבר מביא חבר/, /יישומון ההטבות/, /קול קורא/];

/** Looks for promotion sentences that mention chance. Returns stable ids (hash of the sentence). */
export async function findPromos(html: string): Promise<Promo[]> {
  const lines = html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|td|th|tr|section|article|a|button)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const sentences = textOf(lines.replace(/\n/g, ' ¶ ')).split(/¶|(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length > 8 && s.length < 400);
  const out: Promo[] = [];
  const seen = new Set<string>();
  for (const s of sentences) {
    if (!PROMO_WORDS.test(s) || !/צ'?אנס|צ׳אנס/.test(s)) continue;
    if (STATIC_SENTENCES.some((r) => r.test(s))) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    let factor = 1;
    const fm = s.match(/פי\s?(\d+(?:\.\d+)?)/);
    if (/כפול|כפולה|פי\s?שניים/.test(s)) factor = 2;
    else if (fm && Number(fm[1]) > 1 && Number(fm[1]) <= 10) factor = Number(fm[1]);
    out.push({ id: (await sha256(s)).slice(0, 16), text: s, factor });
  }
  return out;
}

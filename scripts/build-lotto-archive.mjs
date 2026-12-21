// Builds the static Lotto archive (archive/lotto/<year>.json + manifest.json) from the official CSV
// plus the official page of every draw that has a prize table (from draw 2982, 2018). Pages are cached in .tmp/lotto-pages.
//   npx tsx scripts/build-lotto-archive.mjs
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { parseLottoCsv, parseLottoDrawPage } from '../src/shared/lotto-parse';
import { buildLottoArchive } from '../src/shared/lotto-archive';
import { LOTTO } from '../src/shared/lotto';

const OUT = 'archive/lotto', CACHE = '.tmp/lotto-pages', DETAILED_FROM = '2018-01-30'; // draw 2982
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
mkdirSync(OUT, { recursive: true }); mkdirSync(CACHE, { recursive: true });
const get = async (url) => { for (let i = 0; i < 4; i++) { try { const r = await fetch(url, { headers: { 'user-agent': UA } }); if (r.ok) return Buffer.from(await r.arrayBuffer()); } catch {} await new Promise((s) => setTimeout(s, 1500 * (i + 1))); } throw new Error(`fetch failed: ${url}`); };

const csv = new TextDecoder('windows-1255').decode(await get(LOTTO.source.archiveCsv));
const draws = parseLottoCsv(csv);
console.log(`CSV: ${draws.length} draws, ${draws.at(-1).date} → ${draws[0].date}`);
const byNo = new Map(draws.map((d) => [d.no, d]));
let pages = 0, missing = [];
for (const d of draws.filter((x) => x.date >= DETAILED_FROM).sort((a, b) => a.no - b.no)) {
  const f = `${CACHE}/${d.no}.html`;
  let html = existsSync(f) ? readFileSync(f, 'utf8') : '';
  if (!html.includes('טבלת זכיות לוטו')) { html = (await get(`${LOTTO.source.drawPage}${d.no}`)).toString('utf8'); writeFileSync(f, html); }
  try {
    const p = parseLottoDrawPage(html);
    if (p.no !== d.no || p.nums.join() !== d.nums.join() || p.strong !== d.strong) throw new Error(`mismatch with CSV: ${p.no} ${p.nums} ${p.strong}`);
    byNo.set(d.no, { ...d, ...p });
    pages++;
  } catch (e) { missing.push(`${d.no}: ${e.message}`); }
}
const { manifest, files } = buildLottoArchive([...byNo.values()]);
for (const f of files) writeFileSync(`${OUT}/${f.year}.json`, JSON.stringify(f));
writeFileSync(`${OUT}/manifest.json`, JSON.stringify(manifest, null, 1));
console.log(`pages: ${pages}, without prize table: ${missing.length}${missing.length ? '\n  ' + missing.slice(0, 10).join('\n  ') : ''}`);
console.log(`archive: ${manifest.total} draws (${manifest.detailed} with prize tables), ${manifest.firstDate} → ${manifest.lastDate}, last no ${manifest.lastNo}`);
console.log('model:', JSON.stringify(manifest.model));

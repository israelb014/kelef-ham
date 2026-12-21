// Builds the static archive (web/public/archive/<year>.json + manifest.json) from the official CSV.
// Runs on THIS machine (pais.co.il blocks many cloud hosts). Nothing is written to D1.
//   npx tsx scripts/build-archive.mjs [file.csv]
import { writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { parseCsv } from '../src/shared/parse';
import { buildArchive } from '../src/shared/archive';
import { RULES } from '../src/shared/rules';
import { weekday } from '../src/shared/time';

const OUT = 'web/public/archive';
const csvPath = process.argv.find((a) => a.endsWith('.csv'));
let text;
if (csvPath) text = readFileSync(csvPath, 'latin1');
else {
  const r = await fetch(RULES.source.archiveCsv, { headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0' } });
  if (!r.ok) throw new Error(`CSV HTTP ${r.status}`);
  text = Buffer.from(await r.arrayBuffer()).toString('latin1');
  mkdirSync('data', { recursive: true });
  writeFileSync('data/chance.csv', text, 'latin1');
}
const draws = parseCsv(text);
// time of day: when a day has exactly the scheduled number of draws, take the schedule times
const byDay = new Map();
for (const d of draws) (byDay.get(d.date) ?? byDay.set(d.date, []).get(d.date)).push(d);
for (const [date, list] of byDay) {
  const slots = RULES.schedule.byWeekday[String(weekday(date))] ?? [];
  list.sort((a, b) => a.no - b.no);
  if (slots.length === list.length && date >= '2015-01-01') list.forEach((d, i) => (d.time = slots[i]));
}
const { manifest, files } = buildArchive(draws);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const f of files) writeFileSync(`${OUT}/${f.year}.json`, JSON.stringify(f));
writeFileSync(`${OUT}/manifest.json`, JSON.stringify(manifest, null, 1));
console.log(`static archive: ${manifest.total} draws, ${files.length} files, ${manifest.firstDate} → ${manifest.lastDate} (last no ${manifest.lastNo})`);

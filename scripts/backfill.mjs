// Backfill: downloads the official chance archive (CSV) from THIS machine (pais.co.il blocks many cloud hosts),
// rebuilds the draws + archive tables and uploads them to D1 with wrangler. Tickets and settings are not touched.
//   npx tsx scripts/backfill.mjs            → remote D1
//   npx tsx scripts/backfill.mjs --local    → local wrangler dev database
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseCsv } from '../src/shared/parse';
import { buildChunks } from '../src/shared/archive';
import { RULES } from '../src/shared/rules';
import { weekday } from '../src/shared/time';

const local = process.argv.includes('--local');
const csvPath = process.argv.find((a) => a.endsWith('.csv'));
mkdirSync('data', { recursive: true });
let text;
if (csvPath) text = readFileSync(csvPath, 'latin1');
else {
  const r = await fetch(RULES.source.archiveCsv, { headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0' } });
  if (!r.ok) throw new Error(`CSV HTTP ${r.status}`);
  text = Buffer.from(await r.arrayBuffer()).toString('latin1');
  writeFileSync('data/chance.csv', text, 'latin1');
}
const draws = parseCsv(text).sort((a, b) => a.date.localeCompare(b.date) || a.no - b.no);
// time of day: when a day has exactly the scheduled number of draws, take the schedule times
const byDay = new Map();
for (const d of draws) (byDay.get(d.date) ?? byDay.set(d.date, []).get(d.date)).push(d);
for (const [date, list] of byDay) {
  const slots = RULES.schedule.byWeekday[String(weekday(date))] ?? [];
  if (slots.length === list.length && date >= '2015-01-01') list.forEach((d, i) => (d.time = slots[i]));
}
const chunks = buildChunks(draws);
const q = (v) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const lines = ['DELETE FROM draws;', 'DELETE FROM archive_chunks;'];
for (let i = 0; i < draws.length; i += 400) {
  const part = draws.slice(i, i + 400).map((d, k) => `(${i + k + 1},${d.no},${q(d.date)},${q(d.time)},${d.cards.join(',')},'csv')`);
  lines.push(`INSERT INTO draws (seq,no,date,time,s,h,d,c,source) VALUES ${part.join(',')};`);
}
for (const c of chunks) lines.push(`INSERT INTO archive_chunks (year,first_seq,cards,days) VALUES (${c.year},${c.first_seq},${q(c.cards)},${q(c.days)});`);
writeFileSync('data/backfill.sql', lines.join('\n') + '\n');
console.log(`draws: ${draws.length} (${draws[0].date} → ${draws.at(-1).date}), chunks: ${chunks.length}, last no ${draws.at(-1).no}`);
if (process.argv.includes('--dry-run')) process.exit(0);
execFileSync('npx', ['wrangler', 'd1', 'execute', 'kelef-ham', local ? '--local' : '--remote', '--file', 'data/backfill.sql', '-y'], { stdio: 'inherit' });
const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'kelef-ham', local ? '--local' : '--remote', '--json', '--command', 'SELECT COUNT(*) AS n, MAX(no) AS last FROM draws'], { encoding: 'utf8' });
console.log('D1 now:', JSON.stringify(JSON.parse(out)[0].results[0]));

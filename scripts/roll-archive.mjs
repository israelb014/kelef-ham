// Monthly roll (GitHub Actions): moves draws of finished months from D1 (via the Worker's public API) into the static archive.
//   node --import tsx scripts/roll-archive.mjs [--until YYYY-MM-DD]   (default: before the 1st of the current Israel month)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { rollInto } from '../src/shared/archive';
import { ilParts } from '../src/shared/time';

const API = process.env.KH_API ?? 'https://kelef-ham.israelb014.workers.dev';
const DIR = 'web/public/archive';
const i = process.argv.indexOf('--until');
const until = i > 0 ? process.argv[i + 1] : `${ilParts().month}-01`; // exclusive
const manifest = JSON.parse(readFileSync(`${DIR}/manifest.json`, 'utf8'));
const files = new Map(manifest.years.map((y) => [y.year, JSON.parse(readFileSync(`${DIR}/${y.file}`, 'utf8'))]));
const r = await fetch(`${API}/api/recent`);
if (!r.ok) throw new Error(`recent: HTTP ${r.status}`);
const { draws } = await r.json();
const done = draws.filter((d) => d.date < until);
const out = rollInto(manifest, files, done);
if (!out.added) { console.log(`nothing to roll before ${until}`); process.exit(0); }
for (const f of out.changed) writeFileSync(`${DIR}/${f.year}.json`, JSON.stringify(f));
writeFileSync(`${DIR}/manifest.json`, JSON.stringify(out.manifest, null, 1));
if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT, `added=${out.added}\nlast=${out.manifest.lastDate}\n`, { flag: 'a' });
console.log(`rolled ${out.added} draws; archive now ${out.manifest.total} draws up to ${out.manifest.lastDate} (no ${out.manifest.lastNo})`);

// Monthly roll (GitHub Actions): moves Chance and Lotto draws of finished months from D1 (via the Worker's public API)
// into the static archive (archive/ and archive/lotto/).
//   node --import tsx scripts/roll-archive.mjs [--until YYYY-MM-DD]   (default: before the 1st of the current Israel month)
import { readFileSync, writeFileSync } from 'node:fs';
import { rollInto } from '../src/shared/archive';
import { rollLottoInto } from '../src/shared/lotto-archive';
import { ilParts } from '../src/shared/time';
import { rollShadows } from '../src/shared/shadow';

const API = process.env.KH_API ?? 'https://kelef-ham.israelb014.workers.dev';
const DIR = 'archive';
const i = process.argv.indexOf('--until');
const until = i > 0 ? process.argv[i + 1] : `${ilParts().month}-01`; // exclusive
const manifest = JSON.parse(readFileSync(`${DIR}/manifest.json`, 'utf8'));
const files = new Map(manifest.years.map((y) => [y.year, JSON.parse(readFileSync(`${DIR}/${y.file}`, 'utf8'))]));
const r = await fetch(`${API}/api/recent`);
if (!r.ok) throw new Error(`recent: HTTP ${r.status}`);
const { draws } = await r.json();
const done = draws.filter((d) => d.date < until);
const out = rollInto(manifest, files, done);
if (out.added) {
  for (const f of out.changed) writeFileSync(`${DIR}/${f.year}.json`, JSON.stringify(f));
  writeFileSync(`${DIR}/manifest.json`, JSON.stringify(out.manifest, null, 1));
}
console.log(out.added ? `chance: rolled ${out.added} draws; archive now ${out.manifest.total} draws up to ${out.manifest.lastDate} (no ${out.manifest.lastNo})` : `chance: nothing to roll before ${until}`);

// Lotto: same rule (finished months only), archive/lotto/
const LDIR = `${DIR}/lotto`;
const lm = JSON.parse(readFileSync(`${LDIR}/manifest.json`, 'utf8'));
const lfiles = new Map(lm.years.map((y) => [y.year, JSON.parse(readFileSync(`${LDIR}/${y.file}`, 'utf8'))]));
const lr = await fetch(`${API}/api/lotto/recent`);
if (!lr.ok) throw new Error(`lotto recent: HTTP ${lr.status}`);
const lout = rollLottoInto(lfiles, (await lr.json()).draws.filter((d) => d.date < until), lm.lastNo);
if (lout.added) {
  for (const f of lout.changed) writeFileSync(`${LDIR}/${f.year}.json`, JSON.stringify(f));
  writeFileSync(`${LDIR}/manifest.json`, JSON.stringify(lout.manifest, null, 1));
}
console.log(lout.added ? `lotto: rolled ${lout.added} draws; archive now ${lout.manifest.total} draws up to ${lout.manifest.lastDate}` : `lotto: nothing to roll before ${until}`);
// Shadow tickets ("טופס צל"): the checked ones of finished months, archive/shadow/. rolledAt is taken before the read,
// so the Worker deletes from D1 exactly what this run saw (checked_at <= rolledAt).
const SDIR = `${DIR}/shadow`;
const sm = JSON.parse(readFileSync(`${SDIR}/manifest.json`, 'utf8'));
const sfiles = new Map(sm.years.map((y) => [y.year, JSON.parse(readFileSync(`${SDIR}/${y.file}`, 'utf8'))]));
const rolledAt = Date.now();
const sr = await fetch(`${API}/api/shadow/recent`);
if (!sr.ok) throw new Error(`shadow recent: HTTP ${sr.status}`);
const sout = rollShadows(sm, sfiles, (await sr.json()).shadows, until, rolledAt);
if (sout.added) {
  for (const f of sout.changed) writeFileSync(`${SDIR}/${f.year}.json`, JSON.stringify(f));
  writeFileSync(`${SDIR}/manifest.json`, JSON.stringify(sout.manifest, null, 1));
}
console.log(sout.added ? `shadow: rolled ${sout.added} shadow tickets; archive now ${sout.manifest.total}` : `shadow: nothing to roll before ${until}`);
const added = out.added + lout.added + sout.added;
const last = [out.added ? out.manifest.lastDate : '', lout.added ? lout.manifest.lastDate : ''].filter(Boolean).sort().at(-1) ?? '';
if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT, `added=${added}\nlast=${last}\n`, { flag: 'a' });

// Prints the rules fingerprint of a saved how-to-play page (or the live one) – used to fill rules.json after a manual review.
import { readFileSync } from 'node:fs';
const { rulesFingerprint, rulesFingerprintSource } = await import('../src/shared/parse');
const html = process.argv[2] ? readFileSync(process.argv[2], 'utf8') : await (await fetch('https://www.pais.co.il/info/chance-how-to-play.aspx', { headers: { 'user-agent': 'Mozilla/5.0' } })).text();
if (process.argv.includes('--source')) console.log(rulesFingerprintSource(html));
console.log(await rulesFingerprint(html));

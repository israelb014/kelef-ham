
import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
const code = (process.env.KH_CODE ?? readFileSync(process.env.HOME + '/work/keystores/kelef-ham/personal-code.txt', 'utf8')).trim();
const base = process.argv[2] ?? 'http://localhost:5199';
const routes = (process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : 'home,engine,stats,gen,tickets,money,sim').split(',');
// --game=lotto switches the app's game toggle (stored in localStorage) before the screenshots
const game = process.argv.find((a) => a.startsWith('--game='))?.slice(7) ?? 'chance';
mkdirSync('shots', { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
await p.goto(base + '/');
if (!process.argv.includes('--nocode')) await p.evaluate((c) => localStorage.setItem('kh-code', c), code);
await p.evaluate((g) => localStorage.setItem('kh-game', g), game);
for (const r of routes) {
  await p.goto(`${base}/#/${r}`); await p.reload();
  await p.waitForTimeout(r === 'home' ? 2500 : 3000);
  if (r === 'sim') { await p.click(`form[data-form=${game === 'lotto' ? 'l-sim' : 'sim'}] button`); await p.waitForTimeout(2500); }
  await p.screenshot({ path: `shots/${game === 'lotto' ? 'lotto-' : ''}${r}.png`, fullPage: true });
}
console.log('errors:', errs);
await b.close();

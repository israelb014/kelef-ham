
import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { shadowMock } from './shadow-mock.mjs';
// --mock: the shadow screen gets mock shadows + a mock /api/me (no personal code needed; other routes stay live).
// Without --mock the shadow screen is live, but an empty /api/shadow/recent is still filled with the mock list.
const mock = process.argv.includes('--mock');
const nocode = process.argv.includes('--nocode') || mock;
const code = nocode ? '' : (process.env.KH_CODE ?? readFileSync(process.env.HOME + '/work/keystores/kelef-ham/personal-code.txt', 'utf8')).trim();
const base = process.argv[2] ?? 'http://localhost:5199';
const routes = (process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : 'home,engine,stats,gen,tickets,money,sim,shadow').split(',');
const width = Number(process.argv.find((a) => a.startsWith('--width='))?.slice(8) ?? 390);
// --game=lotto switches the app's game toggle (stored in localStorage) before the screenshots
const game = process.argv.find((a) => a.startsWith('--game='))?.slice(7) ?? 'chance';
mkdirSync('shots', { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 1 });
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
await p.goto(base + '/');
if (!nocode) await p.evaluate((c) => localStorage.setItem('kh-code', c), code);
if (mock) await p.evaluate(() => localStorage.setItem('kh-code', 'MOCK0000'));
const M = shadowMock();
const json = (body) => ({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
async function shadowRoutes(on) {
  const handlers = {
    '**/api/shadow/recent': async (rt) => {
      if (mock) return rt.fulfill(json(M.recent));
      const res = await rt.fetch().catch(() => null);
      const live = res?.ok() ? await res.json() : null;
      return rt.fulfill(json(live?.shadows?.length ? live : M.recent));
    },
    ...(mock ? {
      '**/archive/shadow/manifest.json': (rt) => rt.fulfill(json(M.manifest)),
      [`**/archive/shadow/${M.yearFile.year}.json*`]: (rt) => rt.fulfill(json(M.yearFile)),
      '**/api/me': (rt) => (rt.request().method() === 'OPTIONS' ? rt.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } }) : rt.fulfill(json(M.me))),
    } : {}),
  };
  for (const [pat, h] of Object.entries(handlers)) await (on ? p.route(pat, h) : p.unroute(pat));
}
await p.evaluate((g) => localStorage.setItem('kh-game', g), game);
for (const r of routes) {
  if (r === 'shadow') await shadowRoutes(true);
  await p.goto(`${base}/#/${r}`); await p.reload();
  await p.waitForTimeout(r === 'home' ? 2500 : 3000);
  if (r === 'sim') { await p.click(`form[data-form=${game === 'lotto' ? 'l-sim' : 'sim'}] button`); await p.waitForTimeout(2500); }
  await p.screenshot({ path: `shots/${game === 'lotto' ? 'lotto-' : ''}${r}${width !== 390 ? `-${width}` : ''}.png`, fullPage: true });
  if (r === 'shadow') await shadowRoutes(false);
}
console.log('errors:', errs);
await b.close();

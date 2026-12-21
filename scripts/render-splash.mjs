import { chromium } from 'playwright';
import { readFileSync, readdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
const svg = readFileSync('web/public/icon.svg', 'utf8');
const b = await chromium.launch(); const p = await b.newPage();
for (const d of readdirSync('android/app/src/main/res').filter((x) => x.startsWith('drawable'))) {
  const f = `android/app/src/main/res/${d}/splash.png`;
  let info; try { info = execSync(`file ${f}`).toString(); } catch { continue; }
  const m = info.match(/(\d+) x (\d+)/); if (!m) continue;
  const w = +m[1], h = +m[2], s = Math.round(Math.min(w, h) * 0.3);
  await p.setViewportSize({ width: w, height: h });
  await p.setContent(`<body style="margin:0;width:${w}px;height:${h}px;display:grid;place-items:center;background:radial-gradient(90% 60% at 50% 0%,rgba(255,90,31,.35),transparent 70%),#170d0a">${svg.replace('<svg ', `<svg width="${s}" height="${s}" `)}</body>`);
  await p.screenshot({ path: f });
}
await b.close();

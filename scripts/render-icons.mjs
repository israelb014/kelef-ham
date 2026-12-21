// Renders web/public/icon.svg to every PNG the apps need (web, Electron, Android launcher icons).
import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
const svg = readFileSync('web/public/icon.svg', 'utf8');
const fg = svg.replace(/<rect width="512" height="512" rx="112" fill="url\(#bg\)"\/>/, ''); // adaptive foreground
const targets = [
  ['web/public/icon-192.png', 192, svg], ['web/public/icon-512.png', 512, svg],
  ['desktop/build/icon.png', 512, svg], ['desktop/build/icons/512x512.png', 512, svg], ['desktop/build/icons/256x256.png', 256, svg], ['desktop/build/icons/128x128.png', 128, svg], ['desktop/build/icons/64x64.png', 64, svg],
];
const dens = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [d, f] of Object.entries(dens)) {
  targets.push([`android/app/src/main/res/mipmap-${d}/ic_launcher.png`, 48 * f, svg], [`android/app/src/main/res/mipmap-${d}/ic_launcher_round.png`, 48 * f, svg]);
  targets.push([`android/app/src/main/res/mipmap-${d}/ic_launcher_foreground.png`, 108 * f, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-96 -96 704 704">${fg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '')}</svg>`]);
}
const b = await chromium.launch();
const p = await b.newPage();
for (const [file, size, src] of targets) {
  if (file.startsWith('android/') && !process.argv.includes('--android')) continue;
  await p.setViewportSize({ width: size, height: size });
  await p.setContent(`<html><body style="margin:0;background:transparent">${src.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  mkdirSync(dirname(file), { recursive: true });
  await p.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}
await b.close();
console.log('icons done');

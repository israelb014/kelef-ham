// Writes the app version into the Android user agent (the site uses it to offer APK updates) and the desktop package.
import { readFileSync, writeFileSync } from 'node:fs';
const version = (process.env.APP_VERSION || JSON.parse(readFileSync('package.json', 'utf8')).version).replace(/^v/, '');
const cap = JSON.parse(readFileSync('capacitor.config.json', 'utf8'));
cap.android.appendUserAgent = `KelefHamApp/${version}`;
writeFileSync('capacitor.config.json', JSON.stringify(cap, null, 2) + '\n');
console.log('shell config', version);

import './style.css';
import { ICONS } from './icons';
const BASE = 'https://github.com/israelb014/kelef-ham/releases/latest/download/';
const items = [
  { name: 'ווב', desc: 'פותחים בדפדפן, בלי התקנה. אפשר להוסיף למסך הבית.', href: '/', file: '' },
  { name: 'Android', desc: 'קובץ APK. מתקינים ומאשרים "התקנה ממקור לא ידוע".', href: BASE + 'kelef-ham.apk', file: 'kelef-ham.apk' },
  { name: 'Windows', desc: 'מתקין לחיצה אחת. מתעדכן לבד.', href: BASE + 'kelef-ham-setup.exe', file: 'kelef-ham-setup.exe' },
  { name: 'Linux – AppImage', desc: 'כל הפצה. מתעדכן לבד.', href: BASE + 'kelef-ham.AppImage', file: 'kelef-ham.AppImage' },
  { name: 'Linux – deb', desc: 'Debian ו-Ubuntu.', href: BASE + 'kelef-ham.deb', file: 'kelef-ham.deb' },
];
document.getElementById('list')!.innerHTML = items.map((i) => `<div class="card"><div class="row between"><div><h2 style="margin:0 0 4px">${i.name}</h2><p class="small muted" style="margin:0">${i.desc}</p></div>
  <a class="btn ${i.file ? 'primary' : ''}" href="${i.href}" ${i.file ? 'download' : ''} style="text-decoration:none;color:inherit;flex:none">${i.file ? ICONS.download + ' הורדה' : 'פתיחה'}</a></div></div>`).join('');
fetch('https://api.github.com/repos/israelb014/kelef-ham/releases/latest').then((r) => r.json()).then((j: { tag_name?: string }) => { document.getElementById('ver')!.textContent = j.tag_name ?? '—'; }).catch(() => { document.getElementById('ver')!.textContent = '—'; });

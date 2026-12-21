// Electron shell for קלף חם – loads the live site; the shell itself updates through electron-updater (exe, AppImage).
const { app, BrowserWindow, shell, Menu, session } = require('electron');
const path = require('node:path');
const { START, isSiteUrl, isExternalLink, updateMode, userAgentSuffix } = require('./lib.cjs');

const mode = updateMode({ isPackaged: app.isPackaged, platform: process.platform, appImage: process.env.APPIMAGE });
let win = null;
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

function createWindow() {
  win = new BrowserWindow({
    width: 480, height: 900, minWidth: 360, minHeight: 600, title: 'קלף חם', backgroundColor: '#170d0a',
    icon: path.join(__dirname, 'build', 'icon.png'), autoHideMenuBar: true, show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  Menu.setApplicationMenu(null);
  win.webContents.setUserAgent(win.webContents.getUserAgent() + userAgentSuffix(app.getVersion(), mode));
  if (!process.env.KH_HIDDEN) win.once('ready-to-show', () => win.show());
  win.webContents.on('did-fail-load', (_e, code, _d, url, isMain) => {
    if (isMain && code !== -3 && !url.startsWith('file:')) win.loadFile(path.join(__dirname, 'offline.html'));
  });
  win.webContents.setWindowOpenHandler(({ url }) => { if (isSiteUrl(url)) win.loadURL(url); else if (isExternalLink(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (isSiteUrl(url)) return;
    e.preventDefault();
    if (url.startsWith('file:')) { win.loadURL(START); return; }
    if (isExternalLink(url)) shell.openExternal(url);
  });
  win.loadURL(START);
}

function initAutoUpdate() {
  if (mode !== 'auto') return;
  let autoUpdater;
  try { ({ autoUpdater } = require('electron-updater')); } catch { return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('error', (e) => console.warn('updater:', e && e.message));
  autoUpdater.checkForUpdatesAndNotify().catch(() => {});
  setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 6 * 3600 * 1000);
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  createWindow();
  initAutoUpdate();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

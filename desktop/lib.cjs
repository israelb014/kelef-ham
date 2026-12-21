// Pure helpers of the Electron shell (no Electron imports).
const SITE = require('./site.json').url.replace(/\/$/, '');
const START = `${SITE}/`;
function isSiteUrl(url) { try { return new URL(url).origin === SITE; } catch { return false; } }
const isExternalLink = (url) => /^https:\/\//i.test(String(url || ''));
/** electron-updater for exe/AppImage, an in-app banner for .deb, none in dev. */
function updateMode({ isPackaged, platform, appImage }) {
  if (!isPackaged) return 'none';
  if (platform === 'linux' && !appImage) return 'manual';
  return 'auto';
}
/** What the site sees, e.g. "KelefHamDesktop/1.0.0 (auto)". */
const userAgentSuffix = (version, mode) => ` KelefHamDesktop/${version} (${mode})`;
module.exports = { SITE, START, isSiteUrl, isExternalLink, updateMode, userAgentSuffix };

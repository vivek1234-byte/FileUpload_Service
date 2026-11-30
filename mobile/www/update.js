// In-app updates: ask GitHub Releases if a newer VORTEX exists, download it, hand it to Android's installer.
// Only release information is read from GitHub (no account, nothing about the user or their files is sent).
import { REPO, newestRelease } from './core.js';
import { isPhoneApp } from './export.js';

const plugins = () => window.Capacitor?.Plugins ?? {};

// Returns { build, version, url, size } for a newer release, or null (up to date, offline, or not the phone app).
export async function checkForUpdate() {
  if (!isPhoneApp()) return null;
  try {
    const { build } = await plugins().App.getInfo();
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=10`, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return newestRelease(await res.json(), Number(build));
  } catch {
    return null; // offline or GitHub unreachable: just try again next time
  }
}

export class NeedsPermission extends Error {}

// Downloads the update into the app's cache, then opens Android's "Update this app?" screen.
export async function installUpdate(update, onProgress) {
  const { Filesystem, Updater } = plugins();
  if (!(await Updater.canInstall()).allowed) {
    await Updater.openInstallSettings();
    throw new NeedsPermission('Turn on "Allow from this source" for VORTEX, then come back and tap Update again.');
  }
  const listener = await Filesystem.addListener('progress', (p) => {
    const total = p.contentLength > 0 ? p.contentLength : update.size;
    if (total) onProgress?.(Math.min(p.bytes / total, 1));
  });
  try {
    const { path } = await Filesystem.downloadFile({
      url: update.url,
      path: 'vortex-update.apk',
      directory: 'CACHE',
      progress: true,
    });
    onProgress?.(1);
    await Updater.install({ path });
  } finally {
    listener.remove();
  }
}

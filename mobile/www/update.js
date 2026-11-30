// In-app updates, no browser:
//   1. checkForUpdate()   asks GitHub Releases if a newer VORTEX exists (read-only, nothing about the user is sent)
//   2. downloadUpdate()   the app downloads it and checks it: GitHub's SHA-256 checksum, and that it is
//                         VORTEX, newer, and signed with the same key (UpdaterPlugin.java)
//   3. installUpdate()    Android's installer updates the app; files and accounts stay
import { REPO, newestRelease } from './core.js';
import { isPhoneApp } from './export.js';

const plugins = () => window.Capacitor?.Plugins ?? {};

// Returns { build, version, url, size, sha256 } for a newer release, or null.
export async function checkForUpdate() {
  if (!isPhoneApp() || !plugins().Updater) return null;
  try {
    const { build } = await plugins().App.getInfo();
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=10`, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return newestRelease(await res.json(), Number(build));
  } catch {
    return null; // offline or GitHub unreachable: try again next time
  }
}

// Downloads and verifies the update. Resolves { path, sha256 }.
export async function downloadUpdate(update, onProgress) {
  const { Updater } = plugins();
  const listener = await Updater.addListener('downloadProgress', (p) => {
    const total = p.total > 0 ? p.total : update.size;
    if (total) onProgress?.(Math.min(p.bytes / total, 1));
  });
  try {
    return await Updater.download({ url: update.url, sha256: update.sha256 ?? undefined });
  } finally {
    listener.remove();
  }
}

export class NeedsPermission extends Error {}

export async function installUpdate(path) {
  const { Updater } = plugins();
  if (!(await Updater.canInstall()).allowed) {
    await Updater.openInstallSettings();
    throw new NeedsPermission('Turn on "Allow from this source" for VORTEX, then come back. The update continues by itself.');
  }
  await Updater.install({ path });
}

export async function canInstall() {
  return (await plugins().Updater.canInstall()).allowed;
}

// Android's answer about the install: { state: 'waiting' | 'installed' | 'failed', message? }
export function onInstallStatus(callback) {
  return plugins().Updater?.addListener('installStatus', callback);
}

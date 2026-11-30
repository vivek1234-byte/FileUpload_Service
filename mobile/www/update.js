// In-app updates: ask GitHub Releases if a newer VORTEX exists, then hand the download to the phone's browser.
//
// The app deliberately does NOT download or install APKs itself: an app holding the
// REQUEST_INSTALL_PACKAGES permission that installs downloaded APKs looks like a "dropper" to
// Google Play Protect and gets flagged as harmful. The browser downloads the file and Android's
// own installer shows "Update"; Android only accepts it if it is signed with the same key.
//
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

// Opens the update's download in the phone's browser. Capacitor sends any link to another site
// to the system browser, so the app itself stays where it is.
export function openUpdate(update) {
  window.location.href = update.url;
}

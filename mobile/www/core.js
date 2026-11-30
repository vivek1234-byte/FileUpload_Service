// VORTEX app logic: accounts, per-user files, the 5 GB limit.
// Works with any storage "backend" (see storage-opfs.js for the phone, tests/memory-backend.js for tests),
// so the same rules are tested on the laptop and used on the phone.

export const NAME_RE = /^[A-Za-z0-9_-]{3,20}$/;
export const MIN_PASSWORD = 6;
export const MAX_PASSWORD = 200;
export const MB = 1024 * 1024;
export const MAX_FILE_BYTES = 200 * MB;      // largest single file, same as the website
export const QUOTA_BYTES = 5 * 1024 * MB;    // 5 GB per user, same as the website
const PBKDF2_ROUNDS = 150_000;

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}

// Same idea as the website's secure_filename: no folders, no hidden files, safe characters only.
export function cleanFilename(name) {
  let clean = String(name ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')  // é -> e
    .split(/[\\/]/).pop()                                  // drop any folder part
    .replace(/\s+/g, '_')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/^[._]+/, '');                                // no hidden or dot-only names
  if (clean.length > 200) clean = clean.slice(0, 200);
  return clean || null;
}

// ------------------------------------------------------------------ sorting
export const SORTS = {
  'name-asc': 'Name (A–Z)',
  'name-desc': 'Name (Z–A)',
  newest: 'Newest first',
  oldest: 'Oldest first',
  largest: 'Largest first',
  smallest: 'Smallest first',
};

// Natural, case-insensitive name order: "photo2" comes before "photo10", "Apple" next to "apple".
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;

export function sortFiles(files, mode = 'name-asc') {
  const list = [...files];
  const tie = (a, b) => byName(a.name, b.name);
  const orders = {
    'name-asc': tie,
    'name-desc': (a, b) => -tie(a, b),
    newest: (a, b) => (b.modified ?? 0) - (a.modified ?? 0) || tie(a, b),
    oldest: (a, b) => (a.modified ?? 0) - (b.modified ?? 0) || tie(a, b),
    largest: (a, b) => b.size - a.size || tie(a, b),
    smallest: (a, b) => a.size - b.size || tie(a, b),
  };
  return list.sort(orders[mode] ?? tie);
}

// ------------------------------------------------------------------ preview
// Which built-in viewer can show a file, by extension. null = no preview (e.g. .docx, .zip).
const PREVIEW_KINDS = {
  image: 'jpg jpeg png gif webp bmp svg avif ico',
  video: 'mp4 webm m4v 3gp mkv mov',
  audio: 'mp3 m4a wav ogg oga flac aac opus',
  pdf: 'pdf',
  text: 'txt md log csv tsv json xml yml yaml html htm css js mjs ts py java c cpp h hpp sh kt go rs ini conf cfg sql',
};
const PREVIEW_BY_EXT = Object.fromEntries(
  Object.entries(PREVIEW_KINDS).flatMap(([kind, exts]) => exts.split(' ').map((e) => [e, kind])));

export function previewKind(name) {
  const dot = String(name).lastIndexOf('.');
  return dot > 0 ? PREVIEW_BY_EXT[name.slice(dot + 1).toLowerCase()] ?? null : null;
}

// ------------------------------------------------------------------ app updates (GitHub Releases)
export const REPO = 'vivek1234-byte/FileUpload_Service';

// "app-v1.0.13" -> 13 (the Jenkins build number, which is also the Android versionCode)
export function releaseBuild(tag) {
  const m = /^app-v\d+\.\d+\.(\d+)$/.exec(String(tag ?? ''));
  return m ? Number(m[1]) : null;
}

// Picks the newest published release that has a vortex.apk from this repository,
// and returns it only if it is newer than the installed build.
export function newestRelease(releases, installedBuild, repo = REPO) {
  const allowed = `https://github.com/${repo}/releases/download/`;
  let best = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    if (r.draft || r.prerelease) continue;
    const build = releaseBuild(r.tag_name);
    const apk = (r.assets ?? []).find((a) => a.name === 'vortex.apk' && String(a.browser_download_url).startsWith(allowed));
    if (build === null || !apk) continue;
    if (!best || build > best.build) {
      const sha256 = /^sha256:([0-9a-f]{64})$/.exec(String(apk.digest ?? ''))?.[1] ?? null;  // GitHub's checksum of the file
      best = { build, version: r.tag_name.slice('app-v'.length), url: apk.browser_download_url, size: apk.size, sha256 };
    }
  }
  return best && best.build > Number(installedBuild) ? best : null;
}

export function validateRegistration(username, password) {
  if (!NAME_RE.test(username)) return 'Username must be 3–20 letters, numbers, _ or -.';
  if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) return `Password must be ${MIN_PASSWORD}–${MAX_PASSWORD} characters.`;
  return null;
}

// ------------------------------------------------------------------ password hashing (PBKDF2-SHA256)
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export function randomSalt() {
  return toHex(crypto.getRandomValues(new Uint8Array(16)));
}

export async function hashPassword(password, salt, rounds = PBKDF2_ROUNDS) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: rounds }, key, 256);
  return `pbkdf2-sha256$${rounds}$${salt}$${toHex(bits)}`;
}

export async function checkPassword(password, stored) {
  const [, rounds, salt] = String(stored).split('$');
  if (!rounds || !salt) return false;
  const again = await hashPassword(password, salt, Number(rounds));
  // compare in full every time, so a wrong password takes as long as a nearly right one
  let diff = again.length ^ stored.length;
  for (let i = 0; i < Math.max(again.length, stored.length); i++) diff |= again.charCodeAt(i) ^ stored.charCodeAt(i);
  return diff === 0;
}

// ------------------------------------------------------------------ the vault
// backend interface (all async):
//   readText(path) -> string | null      writeText(path, text)
//   list(dirPath) -> [{name, size}]      writeFile(path, file, onProgress) -> size
//   getFile(path) -> File | null         remove(path) -> bool      removeDir(path)
//   rename(fromPath, toPath)
// Paths are arrays of folder/file names.
const USERS = ['users.json'];
const userDir = (key) => ['files', key];

export class Vault {
  constructor(backend, { quota = QUOTA_BYTES, maxFile = MAX_FILE_BYTES } = {}) {
    this.backend = backend;
    this.quota = quota;
    this.maxFile = maxFile;
    this.inFlight = new Map(); // user -> bytes being saved right now
    this.locks = new Map();    // user -> end of that user's queue
  }

  // Runs fn for one user at a time, so two files added together can't both squeeze under the quota.
  async #oneAtATime(key, fn) {
    const before = this.locks.get(key) ?? Promise.resolve();
    let release;
    const mine = new Promise((resolve) => { release = resolve; });
    this.locks.set(key, before.then(() => mine));
    await before;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  // ---------------- accounts
  async users() {
    const text = await this.backend.readText(USERS);
    return text ? JSON.parse(text) : {};
  }

  async #saveUsers(users) {
    await this.backend.writeText(USERS, JSON.stringify(users));
  }

  async register(username, password) {
    username = String(username).trim();
    const problem = validateRegistration(username, password);
    if (problem) throw new Error(problem);
    const key = username.toLowerCase();
    const users = await this.users();
    if (users[key]) throw new Error('That username is already taken on this phone.');
    users[key] = { display: username, hash: await hashPassword(password, randomSalt()), created: Date.now() };
    await this.#saveUsers(users);
    return { key, display: username };
  }

  async login(username, password) {
    const key = String(username).trim().toLowerCase();
    const account = (await this.users())[key];
    // Hash even for unknown names, so both mistakes take the same time.
    const ok = await checkPassword(password, account?.hash ?? 'pbkdf2-sha256$150000$00$00');
    if (!account || !ok) throw new Error('Wrong username or password.');
    return { key, display: account.display };
  }

  async account(key) {
    const account = (await this.users())[key];
    return account ? { key, display: account.display } : null;
  }

  // Deletes every file of the user, then the account. Needs the password again.
  async deleteAccount(key, password) {
    const account = (await this.users())[key];
    if (!account || !(await checkPassword(password, account.hash))) throw new Error('Wrong password.');
    const files = (await this.list(key)).length;
    await this.backend.removeDir(userDir(key));   // files first: if this fails, the account is kept
    const users = await this.users();
    delete users[key];
    await this.#saveUsers(users);
    return { deleted: account.display, files };
  }

  // ---------------- files
  async list(key) {
    return sortFiles(await this.backend.list(userDir(key)));  // [{name, size, modified}]
  }

  async used(key) {
    return (await this.list(key)).reduce((sum, f) => sum + f.size, 0);
  }

  // Returns null if the file fits, otherwise the reason it doesn't.
  async whyNot(key, name, size) {
    if (size > this.maxFile) return `Too large: the limit is ${formatBytes(this.maxFile)} per file`;
    const files = await this.list(key);
    const replacing = files.find((f) => f.name === name)?.size ?? 0;  // replacing frees the old size
    const used = files.reduce((sum, f) => sum + f.size, 0) - replacing + (this.inFlight.get(key) ?? 0);
    if (used + size > this.quota) return `Not enough space: ${formatBytes(Math.max(this.quota - used, 0))} of ${formatBytes(this.quota)} left`;
    return null;
  }

  async save(key, file, onProgress) {
    const name = cleanFilename(file.name);
    if (!name) throw new Error('That file name is not allowed');
    await this.#oneAtATime(key, async () => {   // check and reserve the space together
      const problem = await this.whyNot(key, name, file.size);
      if (problem) throw new Error(problem);
      this.inFlight.set(key, (this.inFlight.get(key) ?? 0) + file.size);
    });
    try {
      const size = await this.backend.writeFile([...userDir(key), name], file, onProgress);
      return { name, size };
    } finally {
      this.inFlight.set(key, this.inFlight.get(key) - file.size);
    }
  }

  async get(key, name) {
    const clean = cleanFilename(name);
    return clean ? this.backend.getFile([...userDir(key), clean]) : null;
  }

  // Renames a file. The new name is cleaned the same way as uploads; an existing file is never overwritten.
  async rename(key, from, to) {
    const source = cleanFilename(from);
    const target = cleanFilename(to);
    if (!target) throw new Error('That name is not allowed');
    const files = await this.list(key);
    if (!source || !files.some((f) => f.name === source)) throw new Error('File not found');
    if (target === source) return source;
    if (files.some((f) => f.name.toLowerCase() === target.toLowerCase() && f.name !== source)) {
      throw new Error(`A file called ${target} already exists`);
    }
    await this.backend.rename([...userDir(key), source], [...userDir(key), target]);
    return target;
  }

  async remove(key, name) {
    const clean = cleanFilename(name);
    if (!clean || !(await this.backend.remove([...userDir(key), clean]))) throw new Error('File not found');
  }
}

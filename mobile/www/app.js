// VORTEX phone app: every file and account lives on this phone.
import { Vault, formatBytes, NAME_RE, QUOTA_BYTES, MAX_FILE_BYTES, SORTS, sortFiles, previewKind } from './core.js';
import { opfsBackend, phoneSpace } from './storage-opfs.js';
import { exportFile, isPhoneApp } from './export.js';
import { checkForUpdate, downloadUpdate, installUpdate, canInstall, onInstallStatus, NeedsPermission } from './update.js';
import { showPreview, closePreview } from './preview.js';

const $ = (id) => document.getElementById(id);
const plugins = () => window.Capacitor?.Plugins ?? {};
const vault = new Vault(opfsBackend);

let me = null;        // { key, display } of the signed-in user
let files = [];       // [{ name, size, modified }]
let mode = 'login';   // or 'register'
let current = null;   // file shown in the file sheet

// ------------------------------------------------------------------ small helpers
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { value == null ? localStorage.removeItem(key) : localStorage.setItem(key, value); } catch { /* private mode */ } },
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

let toastTimer;
function toast(message, bad = false) {
  const t = $('toast');
  t.textContent = message;
  t.className = bad ? 'toast bad' : 'toast';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const dateYearFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
function formatDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `Today ${timeFmt.format(d)}`;
  return (d.getFullYear() === now.getFullYear() ? dateFmt : dateYearFmt).format(d);
}

// File type badge: a short label and a colour group from the extension.
const TYPES = {
  image: 'jpg jpeg png gif webp heic heif bmp svg avif',
  video: 'mp4 mov mkv webm avi 3gp m4v',
  audio: 'mp3 m4a wav ogg flac aac opus',
  pdf: 'pdf',
  doc: 'doc docx odt rtf pages',
  sheet: 'xls xlsx ods csv numbers',
  slide: 'ppt pptx odp key',
  archive: 'zip rar 7z tar gz bz2 xz',
  code: 'js ts py java c cpp h html css json xml yml yaml sh kt go rs',
  text: 'txt md log',
  app: 'apk',
};
const EXT_TYPE = Object.fromEntries(Object.entries(TYPES).flatMap(([type, exts]) => exts.split(' ').map((e) => [e, type])));
function fileType(name) {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return { label: (ext || 'file').slice(0, 4), type: EXT_TYPE[ext] ?? 'other' };
}
function badge(name, element = el('span')) {
  const { label, type } = fileType(name);
  element.className = `badge t-${type}`;
  element.textContent = label;
  return element;
}

// ------------------------------------------------------------------ sheets, dialogs and the Back button
function openDialog(dialog) {
  if (!dialog.open) dialog.showModal();
}
function closeDialog(dialog, value = 'cancel') {
  if (dialog.open) dialog.close(value);
}
// Tapping the dark area outside a sheet or dialog closes it.
document.querySelectorAll('dialog').forEach((dialog) => {
  dialog.addEventListener('click', (e) => {
    const r = dialog.getBoundingClientRect();
    const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    if (e.target === dialog && outside) closeDialog(dialog);
  });
  dialog.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeDialog(dialog)));
});

// Android Back button: close the top popup first, then clear the search, then leave the app.
plugins().App?.addListener('backButton', () => {
  const open = [...document.querySelectorAll('dialog[open]')].pop();
  if (open) return closeDialog(open);
  if (selecting) return stopSelecting();
  if ($('search').value) { $('search').value = ''; return render(); }
  plugins().App.exitApp();
});

// Asks before something destructive. Resolves true only on the OK button.
function confirmDialog({ title, text, ok, danger = false }) {
  const dialog = $('confirm');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  const okButton = $('confirm-ok');
  okButton.textContent = ok;
  okButton.className = danger ? 'btn danger' : 'btn primary';
  dialog.returnValue = '';
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
    openDialog(dialog);
    (danger ? $('confirm-cancel') : okButton).focus(); // deleting defaults to Cancel
  });
}

// ------------------------------------------------------------------ light / dark / system
const THEME_KEY = 'vortex-theme';
const systemDark = matchMedia('(prefers-color-scheme: dark)');
const themeChoice = () => store.get(THEME_KEY) || 'system';
const isDark = () => (themeChoice() === 'system' ? systemDark.matches : themeChoice() === 'dark');

function applyTheme() {
  const choice = themeChoice();
  if (choice === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
  const dark = isDark();
  // The header button shows what tapping it switches to.
  document.querySelectorAll('.theme-btn').forEach((b) => {
    b.replaceChildren(icon(dark ? 'sun' : 'moon'));
    b.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  });
  document.querySelectorAll('[data-theme-choice]').forEach((b) => {
    const on = b.dataset.themeChoice === choice;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
  // Status bar icons: light icons on the dark theme, dark icons on the light theme.
  plugins().SystemBars?.setStyle({ style: dark ? 'DARK' : 'LIGHT' }).catch(() => {});
}
function setTheme(choice) {
  store.set(THEME_KEY, choice === 'system' ? null : choice);
  applyTheme();
}
document.querySelectorAll('.theme-btn').forEach((b) => b.addEventListener('click', () => setTheme(isDark() ? 'light' : 'dark')));
document.querySelectorAll('[data-theme-choice]').forEach((b) => b.addEventListener('click', () => setTheme(b.dataset.themeChoice)));
systemDark.addEventListener('change', applyTheme);

// ------------------------------------------------------------------ sign in / sign out
function setMode(next) {
  mode = next;
  const register = mode === 'register';
  $('tab-login').classList.toggle('active', !register);
  $('tab-register').classList.toggle('active', register);
  $('tab-login').setAttribute('aria-selected', String(!register));
  $('tab-register').setAttribute('aria-selected', String(register));
  $('auth-submit').textContent = register ? 'Create account' : 'Sign in';
  $('password').autocomplete = register ? 'new-password' : 'current-password';
  $('auth-hint').textContent = register ? 'Username: 3–20 letters, numbers, _ or -. Password: at least 6 characters.' : '';
  $('auth-error').hidden = true;
}
$('tab-login').addEventListener('click', () => setMode('login'));
$('tab-register').addEventListener('click', () => setMode('register'));

$('pw-toggle').addEventListener('click', () => {
  const show = $('password').type === 'password';
  $('password').type = show ? 'text' : 'password';
  $('pw-toggle').replaceChildren(icon(show ? 'eye-off' : 'eye'));
  $('pw-toggle').setAttribute('aria-label', show ? 'Hide password' : 'Show password');
});

function showAuthError(message) {
  $('auth-error').textContent = message;
  $('auth-error').hidden = false;
}

$('auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = $('username').value.trim();
  const password = $('password').value;
  if (!username || !password) return showAuthError('Enter your username and password.');
  if (mode === 'register' && !NAME_RE.test(username)) return showAuthError('Username must be 3–20 letters, numbers, _ or -.');

  const button = $('auth-submit');
  button.disabled = true;
  try {
    me = mode === 'register' ? await vault.register(username, password) : await vault.login(username, password);
    store.set('vortex-session', me.key);
    $('password').value = '';
    showApp();
    if (mode === 'register') toast(`Welcome, ${me.display}!`);
  } catch (err) {
    showAuthError(err.message);
  } finally {
    button.disabled = false;
  }
});

function signOut(message) {
  me = null;
  files = [];
  store.set('vortex-session', null);
  document.querySelectorAll('dialog[open]').forEach((d) => d.close('cancel'));
  $('app-screen').hidden = true;
  $('auth-screen').hidden = false;
  $('uploads').replaceChildren();
  $('uploads-card').hidden = true;
  $('search').value = '';
  selecting = false;
  selected.clear();
  document.body.classList.remove('selecting');
  setMode('login');
  if (message) showAuthError(message);
}

function showApp() {
  $('auth-screen').hidden = true;
  $('app-screen').hidden = false;
  $('hello').textContent = `Hi, ${me.display}`;
  $('account-btn').textContent = me.display[0];
  refresh();
}

// ------------------------------------------------------------------ files: list, search, sort
const SORT_KEY = 'vortex-sort';
$('sort').replaceChildren(...Object.entries(SORTS).map(([value, label]) => {
  const option = el('option', null, label);
  option.value = value;
  return option;
}));
$('sort').value = SORTS[store.get(SORT_KEY)] ? store.get(SORT_KEY) : 'name-asc';
$('sort').addEventListener('change', () => { store.set(SORT_KEY, $('sort').value); render(); });
$('search').addEventListener('input', () => render());

async function refresh() {
  try {
    files = await vault.list(me.key);
    render();
  } catch (err) {
    toast(`Could not read your files: ${err.message}`, true);
  }
}

function usedBytes() { return files.reduce((sum, f) => sum + f.size, 0); }

async function renderStorage() {
  const used = usedBytes();
  const share = Math.min(used / QUOTA_BYTES, 1);
  $('used').textContent = formatBytes(used);
  $('of').textContent = `of ${formatBytes(QUOTA_BYTES)}`;
  $('used-pct').textContent = `${share > 0 && share < 0.01 ? '<1' : Math.round(share * 100)}%`;
  $('usage-bar').style.width = `${Math.max(share * 100, used ? 1.5 : 0).toFixed(1)}%`;
  const meter = $('usage-bar').parentElement;
  meter.classList.toggle('warn', share >= 0.8 && share < 0.98);
  meter.classList.toggle('full', share >= 0.98);
  $('file-count').textContent = files.length ? `${files.length} file${files.length === 1 ? '' : 's'} · up to ${formatBytes(MAX_FILE_BYTES)} each` : `Up to ${formatBytes(MAX_FILE_BYTES)} per file`;
  const space = await phoneSpace();
  $('phone-space').textContent = space ? `${formatBytes(space.free)} free on phone` : '';
}

function render() {
  const query = $('search').value.trim().toLowerCase();
  const shown = sortFiles(files, $('sort').value).filter((f) => !query || f.name.toLowerCase().includes(query));

  $('files').replaceChildren(...shown.map((f) => {
    const row = el('button', 'file-row');
    row.type = 'button';
    const main = el('span', 'fmain');
    main.append(el('span', 'fname', f.name), el('span', 'fmeta', [formatBytes(f.size), formatDate(f.modified)].filter(Boolean).join(' · ')));
    if (selecting) {
      const check = el('span', 'check');
      check.append(icon('check'));
      row.classList.toggle('selected', selected.has(f.name));
      row.setAttribute('aria-pressed', String(selected.has(f.name)));
      row.append(check, badge(f.name), main);
      row.addEventListener('click', () => toggleSelected(f.name));
    } else {
      const more = el('span', 'more');
      more.append(icon('more'));
      row.append(badge(f.name), main, more);
      row.addEventListener('click', () => openFileSheet(f));
    }
    // Long-press (or right-click) a file to start selecting several.
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (!selecting) startSelecting(f.name);
    });
    const li = el('li');
    li.append(row);
    return li;
  }));

  $('empty').hidden = files.length > 0;
  $('no-match').hidden = !(files.length > 0 && shown.length === 0);
  $('no-match').textContent = `No files match “${$('search').value.trim()}”.`;
  document.querySelector('.toolbar').hidden = files.length === 0;
  updateSelectBar();
  renderStorage();
}

// ------------------------------------------------------------------ selecting several files
let selecting = false;
const selected = new Set();

function startSelecting(first) {
  selecting = true;
  selected.clear();
  if (first) selected.add(first);
  document.body.classList.add('selecting');
  render();
}

function stopSelecting() {
  selecting = false;
  selected.clear();
  document.body.classList.remove('selecting');
  render();
}

function toggleSelected(name) {
  if (selected.has(name)) selected.delete(name);
  else selected.add(name);
  render();
}

function visibleNames() {
  const query = $('search').value.trim().toLowerCase();
  return files.filter((f) => !query || f.name.toLowerCase().includes(query)).map((f) => f.name);
}

function updateSelectBar() {
  // forget files that no longer exist
  for (const name of [...selected]) if (!files.some((f) => f.name === name)) selected.delete(name);
  $('select-bar').hidden = !selecting;
  $('select-btn').classList.toggle('on', selecting);
  if (!selecting) return;
  const bytes = files.filter((f) => selected.has(f.name)).reduce((sum, f) => sum + f.size, 0);
  $('sel-count').textContent = selected.size ? `${selected.size} selected · ${formatBytes(bytes)}` : 'Tap files to select';
  const all = visibleNames();
  $('sel-all').textContent = all.length && all.every((n) => selected.has(n)) ? 'Clear' : 'Select all';
  $('sel-save').disabled = $('sel-delete').disabled = selected.size === 0;
}

$('select-btn').addEventListener('click', () => (selecting ? stopSelecting() : startSelecting()));
$('sel-cancel').addEventListener('click', stopSelecting);
$('sel-all').addEventListener('click', () => {
  const all = visibleNames();
  if (all.every((n) => selected.has(n))) all.forEach((n) => selected.delete(n));
  else all.forEach((n) => selected.add(n));
  render();
});

$('sel-delete').addEventListener('click', async () => {
  const names = [...selected];
  const bytes = files.filter((f) => selected.has(f.name)).reduce((sum, f) => sum + f.size, 0);
  const yes = await confirmDialog({
    title: `Delete ${names.length} file${names.length === 1 ? '' : 's'}?`,
    text: `${formatBytes(bytes)} will be removed for good.`,
    ok: 'Delete',
    danger: true,
  });
  if (!yes) return;
  let done = 0;
  for (const name of names) {
    try { await vault.remove(me.key, name); done++; } catch { /* already gone */ }
  }
  toast(`Deleted ${done} file${done === 1 ? '' : 's'}`);
  selected.clear();
  await refresh();
  stopSelecting();
});

$('sel-save').addEventListener('click', async () => {
  const names = [...selected];
  let done = 0;
  for (const name of names) {
    toast(`Saving ${done + 1} of ${names.length}…`);
    try {
      const file = await vault.get(me.key, name);
      if (file) { await exportFile(file, name); done++; }
    } catch (err) {
      toast(`${name}: ${err.message}`, true);
    }
  }
  toast(`Saved ${done} file${done === 1 ? '' : 's'} to ${isPhoneApp() ? 'Documents/VORTEX' : 'your Downloads folder'}`);
  stopSelecting();
});

// ------------------------------------------------------------------ one file: save a copy / delete
function openFileSheet(f) {
  current = f;
  badge(f.name, $('fs-badge'));
  $('fs-name').textContent = f.name;
  $('fs-meta').textContent = [formatBytes(f.size), f.modified ? `added ${formatDate(f.modified)}` : ''].filter(Boolean).join(' · ');
  const canPreview = previewKind(f.name) !== null;
  $('fs-preview').querySelector('small').textContent = canPreview ? 'Open it here, without leaving VORTEX' : `No preview for .${fileType(f.name).label} files: use Save to phone`;
  $('fs-preview').disabled = !canPreview;
  $('fs-save').querySelector('b').textContent = isPhoneApp() ? 'Save to phone' : 'Download';
  $('fs-save').querySelector('small').textContent = isPhoneApp() ? 'Copy to Documents/VORTEX' : 'Save a copy to this computer';
  openDialog($('file-sheet'));
}

$('fs-preview').addEventListener('click', async () => {
  const f = current;
  closeDialog($('file-sheet'));
  $('viewer-name').textContent = f.name;
  $('viewer-meta').textContent = [formatBytes(f.size), formatDate(f.modified)].filter(Boolean).join(' · ');
  openDialog($('viewer'));
  try {
    const file = await vault.get(me.key, f.name);
    if (!file) throw new Error('File not found');
    await showPreview(file, f.name, $('viewer-body'));
  } catch (err) {
    closeDialog($('viewer'));
    toast(`${f.name}: ${err.message}`, true);
  }
});
$('viewer').addEventListener('close', () => closePreview($('viewer-body')));
$('viewer-save').addEventListener('click', () => {
  closeDialog($('viewer'));
  $('fs-save').click();
});

$('fs-rename').addEventListener('click', () => {
  const f = current;
  closeDialog($('file-sheet'));
  const input = $('rename-input');
  input.value = f.name;
  $('rename-error').hidden = true;
  openDialog($('rename-dialog'));
  input.focus();
  const dot = f.name.lastIndexOf('.');
  input.setSelectionRange(0, dot > 0 ? dot : f.name.length);  // select the name, keep the extension
});
$('rename-cancel').addEventListener('click', () => closeDialog($('rename-dialog')));
$('rename-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = current;
  const button = $('rename-save');
  button.disabled = true;
  try {
    const name = await vault.rename(me.key, f.name, $('rename-input').value);
    closeDialog($('rename-dialog'));
    if (name !== f.name) toast(`Renamed to ${name}`);
    refresh();
  } catch (err) {
    $('rename-error').textContent = err.message;
    $('rename-error').hidden = false;
  } finally {
    button.disabled = false;
  }
});

$('fs-save').addEventListener('click', async () => {
  const f = current;
  closeDialog($('file-sheet'));
  try {
    const file = await vault.get(me.key, f.name);
    if (!file) throw new Error('File not found');
    toast(`Saving ${f.name}…`);
    const place = await exportFile(file, f.name);
    toast(`Saved to ${place}`);
  } catch (err) {
    toast(`${f.name}: ${err.message}`, true);
  }
});

$('fs-delete').addEventListener('click', async () => {
  const f = current;
  closeDialog($('file-sheet'));
  const yes = await confirmDialog({ title: 'Delete this file?', text: `${f.name} (${formatBytes(f.size)}) will be removed for good.`, ok: 'Delete', danger: true });
  if (!yes) return;
  try {
    await vault.remove(me.key, f.name);
    toast(`Deleted ${f.name}`);
    refresh();
  } catch (err) {
    toast(`${f.name}: ${err.message}`, true);
  }
});

// ------------------------------------------------------------------ account sheet
$('account-btn').addEventListener('click', () => {
  $('as-avatar').textContent = me.display[0];
  $('as-name').textContent = me.display;
  $('as-meta').textContent = `${files.length} file${files.length === 1 ? '' : 's'} · ${formatBytes(usedBytes())} used`;
  applyTheme();
  plugins().App?.getInfo()
    .then(({ version, build }) => { $('as-version').textContent = `VORTEX ${version} (build ${build})`; })
    .catch(() => {});
  openDialog($('account-sheet'));
});
$('as-logout').addEventListener('click', () => signOut());

const deleteDialog = $('delete-dialog');
$('as-delete').addEventListener('click', () => {
  closeDialog($('account-sheet'));
  const n = files.length;
  $('delete-summary').textContent = n ? `your ${n} file${n === 1 ? '' : 's'} (${formatBytes(usedBytes())})` : 'all your files';
  $('delete-password').value = '';
  $('delete-error').hidden = true;
  openDialog(deleteDialog);
  $('delete-cancel').focus(); // the safe choice is selected by default
});
$('delete-cancel').addEventListener('click', () => closeDialog(deleteDialog));

$('delete-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const password = $('delete-password').value;
  const showError = (message) => { $('delete-error').textContent = message; $('delete-error').hidden = false; };
  if (!password) return showError('Enter your password.');
  const button = $('delete-confirm');
  button.disabled = true;
  try {
    await vault.deleteAccount(me.key, password);
    closeDialog(deleteDialog);
    signOut();
    toast('Your account and all its files were deleted.');
  } catch (err) {
    showError(err.message);
  } finally {
    $('delete-password').value = '';
    button.disabled = false;
  }
});

// ------------------------------------------------------------------ add files
function addFile(file) {
  $('uploads-card').hidden = false;
  const li = el('li');
  const line = el('div', 'line');
  const state = el('span', 'state', 'Saving…');
  line.append(el('span', 'name', file.name), state);
  const bar = el('div', 'bar');
  const fill = el('i');
  bar.append(fill);
  li.append(line, bar);
  $('uploads').prepend(li);

  const fadeOut = (after) => setTimeout(() => {
    li.classList.add('fading');
    setTimeout(() => {
      li.remove();
      if (!$('uploads').children.length) $('uploads-card').hidden = true;
    }, 400);
  }, after);

  vault.save(me.key, file, (p) => {
    const pct = Math.round(p * 100);
    fill.style.width = `${pct}%`;
    state.textContent = `${pct}%`;
  }).then(({ name }) => {
    li.className = 'done';
    state.textContent = name === file.name ? 'Saved ✓' : `Saved as ${name} ✓`;
    fill.style.width = '100%';
    refresh();
    fadeOut(2500);
  }, (err) => {
    li.className = 'failed';
    state.textContent = err.message;
    fill.style.width = '100%';
    fadeOut(9000);
  });
}

const pickFiles = () => $('file-input').click();
$('fab').addEventListener('click', pickFiles);
$('empty-add').addEventListener('click', pickFiles);
$('file-input').addEventListener('change', (e) => {
  if (me) [...e.target.files].forEach(addFile);
  e.target.value = '';
});

// Drag and drop still works when the app is opened in a desktop browser for testing.
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  if (me && e.dataTransfer?.files?.length) [...e.dataTransfer.files].forEach(addFile);
});

// ------------------------------------------------------------------ in-app updates
// A new release is downloaded automatically, checked, then installed with one tap (or none, see UpdaterPlugin).
let update = null;          // newer release found on GitHub
let ready = null;           // { path } of the downloaded, verified update
let phase = 'idle';         // idle | downloading | ready | permission | installing | failed
let lastCheck = 0;
let dismissed = null;       // build the user said "Later" to (until the app is reopened)

function setBanner({ show, title, sub, go = null, later = true }) {
  document.querySelectorAll('.update-banner').forEach((b) => {
    b.hidden = !show;
    if (!show) return;
    b.querySelector('.ub-title').textContent = title;
    b.querySelector('.ub-sub').textContent = sub;
    const goButton = b.querySelector('.ub-go');
    goButton.hidden = !go;
    if (go) goButton.textContent = go;
    b.querySelector('.ub-later').hidden = !later;
  });
}

function showReady() {
  phase = 'ready';
  if (dismissed === update.build) return setBanner({ show: false });
  setBanner({ show: true, title: `VORTEX ${update.version} is ready`, sub: 'Downloaded and checked: genuine VORTEX update. Your files stay.', go: 'Install' });
}

async function startDownload() {
  phase = 'downloading';
  const label = `Downloading VORTEX ${update.version}`;
  setBanner({ show: dismissed !== update.build, title: label, sub: `0% of ${formatBytes(update.size)}`, later: true });
  try {
    ready = await downloadUpdate(update, (p) => {
      if (dismissed !== update.build) setBanner({ show: true, title: label, sub: `${Math.round(p * 100)}% of ${formatBytes(update.size)}` });
    });
    showReady();
  } catch (err) {
    phase = 'failed';
    setBanner({ show: true, title: 'Update download failed', sub: err.message || 'Check your internet connection.', go: 'Try again' });
  }
}

async function install() {
  phase = 'installing';
  setBanner({ show: true, title: `Installing VORTEX ${update.version}…`, sub: 'The app will restart by itself. Your files stay.', later: false });
  try {
    await installUpdate(ready.path);
  } catch (err) {
    if (err instanceof NeedsPermission) {
      phase = 'permission';
      setBanner({ show: true, title: 'Allow VORTEX to install its updates', sub: err.message, go: 'Open settings' });
    } else {
      phase = 'failed';
      setBanner({ show: true, title: 'Update failed', sub: err.message, go: 'Try again' });
    }
  }
}

async function checkUpdates(force = false) {
  if (['downloading', 'installing'].includes(phase)) return;
  if (!force && Date.now() - lastCheck < 30 * 60 * 1000) return;
  lastCheck = Date.now();
  const found = await checkForUpdate();
  if (!found) return;
  if (update?.build === found.build && ready) return showReady();
  update = found;
  ready = null;
  startDownload();
}

document.querySelectorAll('.ub-later').forEach((b) => b.addEventListener('click', () => {
  dismissed = update?.build ?? null;
  setBanner({ show: false });
}));

document.querySelectorAll('.ub-go').forEach((b) => b.addEventListener('click', () => {
  if (!update) return;
  if (phase === 'ready' || phase === 'permission') return install();
  if (phase === 'failed') return ready ? install() : startDownload();
}));

onInstallStatus?.(({ state, message }) => {
  if (state === 'waiting') {
    setBanner({ show: true, title: `Confirm VORTEX ${update?.version ?? ''}`, sub: 'Tap "Update" in Android\'s window to finish.', later: false });
  } else if (state === 'failed') {
    phase = 'failed';
    setBanner({ show: true, title: 'Update was not installed', sub: message || 'Android stopped the update.', go: 'Try again' });
  }
});

// Back in the app: continue after the permission switch, and look for new releases (at most every 30 minutes).
plugins().App?.addListener('resume', async () => {
  if (phase === 'permission' && ready && (await canInstall())) return install();
  checkUpdates();
});

// After an update the app starts fresh: say so once.
async function announceUpdate() {
  const info = await plugins().App?.getInfo().catch(() => null);
  if (!info) return;
  const previous = store.get('vortex-version');
  if (previous && previous !== info.version) toast(`Updated to VORTEX ${info.version} ✓`);
  store.set('vortex-version', info.version);
}

// ------------------------------------------------------------------ start
async function start() {
  applyTheme();
  setMode('login');
  $('auth-submit').disabled = false;
  if (!navigator.storage?.getDirectory) {
    $('auth-screen').hidden = false;
    showAuthError('This phone\'s browser engine is too old to store files. Update "Android System WebView" from the Play Store.');
    $('auth-submit').disabled = true;
    return;
  }
  const key = store.get('vortex-session');
  me = key ? await vault.account(key) : null;
  if (me) showApp();
  else signOut();
  announceUpdate();
  checkUpdates(true);
}
start();

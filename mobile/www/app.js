// VORTEX phone app: the same screens as the website, but every file and account lives on this phone.
import { Vault, formatBytes, NAME_RE, QUOTA_BYTES, MAX_FILE_BYTES } from './core.js';
import { opfsBackend, phoneSpace } from './storage-opfs.js';
import { exportFile, isPhoneApp } from './export.js';

const $ = (id) => document.getElementById(id);
const SESSION_KEY = 'vortex-session';
const vault = new Vault(opfsBackend);

let me = null;        // { key, display } of the signed-in user
let files = [];
let mode = 'login';   // or 'register'

// ------------------------------------------------------------------ helpers
function readSession() { try { return localStorage.getItem(SESSION_KEY); } catch { return null; } }
function writeSession(key) {
  try { key ? localStorage.setItem(SESSION_KEY, key) : localStorage.removeItem(SESSION_KEY); } catch { /* ignore */ }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

let toastTimer;
function toast(message, bad = false) {
  const t = $('toast');
  t.textContent = message;
  t.className = bad ? 'toast bad' : 'toast';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
}

// Asks before anything is saved out or deleted. Resolves true only on the OK button.
function confirmDialog({ title, text, ok, danger = false }) {
  const dialog = $('confirm');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  const okButton = $('confirm-ok');
  okButton.textContent = ok;
  okButton.className = danger ? 'danger' : 'primary';
  dialog.returnValue = '';
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
    dialog.showModal();
    (danger ? $('confirm-cancel') : okButton).focus(); // deleting defaults to Cancel
  });
}
$('confirm').addEventListener('click', (e) => { if (e.target === $('confirm')) $('confirm').close('cancel'); });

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
    writeSession(me.key);
    $('password').value = '';
    showApp();
  } catch (err) {
    showAuthError(err.message);
  } finally {
    button.disabled = false;
  }
});

function signOut(message) {
  me = null;
  files = [];
  writeSession(null);
  $('app').hidden = true;
  $('user-box').hidden = true;
  $('auth').hidden = false;
  $('uploads').replaceChildren();
  setMode('login');
  if (message) showAuthError(message);
}
$('logout').addEventListener('click', () => signOut());

function showApp() {
  $('auth').hidden = true;
  $('app').hidden = false;
  $('user-box').hidden = false;
  $('user-name').textContent = me.display;
  refresh();
}

// ------------------------------------------------------------------ file list
async function refresh() {
  try {
    files = await vault.list(me.key);
    render();
  } catch (err) {
    toast(`Could not read your files: ${err.message}`, true);
  }
}

function usedBytes() { return files.reduce((sum, f) => sum + f.size, 0); }

async function renderUsage() {
  const used = usedBytes();
  const share = Math.min(used / QUOTA_BYTES, 1);
  $('usage-text').textContent = `${formatBytes(used)} of ${formatBytes(QUOTA_BYTES)} used`;
  $('usage-bar').style.width = `${(share * 100).toFixed(1)}%`;
  const meter = $('usage-bar').parentElement;
  meter.classList.toggle('warn', share >= 0.8 && share < 0.98);
  meter.classList.toggle('full', share >= 0.98);
  $('limits').textContent = `Up to ${formatBytes(MAX_FILE_BYTES)} per file · ${formatBytes(QUOTA_BYTES)} in total`;
  const space = await phoneSpace();
  $('phone-space').textContent = space ? `Stored on this phone · about ${formatBytes(space.free)} free for the app` : 'Stored on this phone';
}

function render() {
  const items = files.map((f) => {
    const li = el('li');
    const save = el('button', 'small-btn', isPhoneApp() ? 'Save to phone' : 'Download');
    save.type = 'button';
    save.addEventListener('click', () => askSave(f));
    const remove = el('button', 'small-btn del', 'Delete');
    remove.type = 'button';
    remove.addEventListener('click', () => askDelete(f));
    const actions = el('div', 'actions');
    actions.append(save, remove);
    li.append(el('span', 'name', f.name), el('span', 'size', formatBytes(f.size)), actions);
    return li;
  });
  $('files').replaceChildren(...items);
  $('files').hidden = files.length === 0;
  $('empty').hidden = files.length > 0;
  $('count').textContent = files.length ? `${files.length} file${files.length === 1 ? '' : 's'}` : '';
  renderUsage();
}

// ------------------------------------------------------------------ save a copy / delete
async function askSave(f) {
  const where = isPhoneApp() ? 'A copy goes to Documents/VORTEX on this phone.' : '';
  const yes = await confirmDialog({ title: isPhoneApp() ? 'Save to phone?' : 'Download this file?', text: `${f.name} (${formatBytes(f.size)}). ${where}`, ok: isPhoneApp() ? 'Save' : 'Download' });
  if (!yes) return;
  try {
    const file = await vault.get(me.key, f.name);
    if (!file) throw new Error('File not found');
    const place = await exportFile(file, f.name);
    toast(`Saved to ${place}`);
  } catch (err) {
    toast(`${f.name}: ${err.message}`, true);
  }
}

async function askDelete(f) {
  const yes = await confirmDialog({ title: 'Delete this file?', text: `${f.name} will be removed for good.`, ok: 'Delete', danger: true });
  if (!yes) return;
  try {
    await vault.remove(me.key, f.name);
    toast(`Deleted ${f.name}`);
    refresh();
  } catch (err) {
    toast(`${f.name}: ${err.message}`, true);
  }
}

// ------------------------------------------------------------------ delete account
const deleteDialog = $('delete-dialog');
$('delete-account').addEventListener('click', () => {
  const n = files.length;
  $('delete-summary').textContent = n ? `your ${n} file${n === 1 ? '' : 's'} (${formatBytes(usedBytes())})` : 'all your files';
  $('delete-password').value = '';
  $('delete-error').hidden = true;
  deleteDialog.showModal();
  $('delete-cancel').focus(); // the safe choice is selected by default
});
$('delete-cancel').addEventListener('click', () => deleteDialog.close());
deleteDialog.addEventListener('click', (e) => { if (e.target === deleteDialog) deleteDialog.close(); });

$('delete-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const password = $('delete-password').value;
  const showError = (message) => { $('delete-error').textContent = message; $('delete-error').hidden = false; };
  if (!password) return showError('Enter your password.');
  const button = $('delete-confirm');
  button.disabled = true;
  try {
    await vault.deleteAccount(me.key, password);
    deleteDialog.close();
    signOut();
    toast('Your account and all your files were deleted.');
  } catch (err) {
    showError(err.message);
  } finally {
    $('delete-password').value = '';
    button.disabled = false;
  }
});

// ------------------------------------------------------------------ add files
function addFile(file) {
  const li = el('li');
  const line = el('div', 'line');
  const state = el('span', 'state', 'Saving…');
  line.append(el('span', 'name', file.name), state);
  const bar = el('div', 'bar');
  const fill = el('i');
  bar.append(fill);
  li.append(line, bar);
  $('uploads').prepend(li);

  vault.save(me.key, file, (p) => {
    const pct = Math.round(p * 100);
    fill.style.width = `${pct}%`;
    state.textContent = `${pct}%`;
  }).then(({ name }) => {
    li.className = 'done';
    state.textContent = name === file.name ? 'Saved' : `Saved as ${name}`;
    fill.style.width = '100%';
    refresh();
  }, (err) => {
    li.className = 'failed';
    state.textContent = err.message;
    fill.style.width = '100%';
  });
}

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

// ------------------------------------------------------------------ start
async function start() {
  setMode('login');
  $('auth-submit').disabled = false;
  if (!navigator.storage?.getDirectory) {
    showAuthError('This phone\'s browser engine is too old to store files. Update "Android System WebView" from the Play Store.');
    $('auth').hidden = false;
    $('auth-submit').disabled = true;
    return;
  }
  const key = readSession();
  me = key ? await vault.account(key) : null;
  if (me) showApp();
  else signOut();
}
start();

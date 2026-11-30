import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vault, cleanFilename, formatBytes, hashPassword, checkPassword, sortFiles, releaseBuild, newestRelease, previewKind, MB } from '../www/core.js';
import { memoryBackend } from './memory-backend.js';

const file = (name, size) => new File([new Uint8Array(size)], name);
const plain = (files) => files.map(({ name, size }) => ({ name, size }));  // without dates
const newVault = (opts) => {
  const backend = memoryBackend();
  return { vault: new Vault(backend, opts), backend };
};

// ------------------------------------------------------------------ accounts
test('register, sign in, names are case-insensitive but keep their capitals', async () => {
  const { vault } = newVault();
  await vault.register('Alice_1', 'secret123');
  const me = await vault.login('alice_1', 'secret123');
  assert.deepEqual(me, { key: 'alice_1', display: 'Alice_1' });
});

test('a name can only be taken once (any capitals)', async () => {
  const { vault } = newVault();
  await vault.register('alice', 'secret123');
  await assert.rejects(vault.register('ALICE', 'another1'), /already taken/);
});

test('wrong password and unknown user give the same error', async () => {
  const { vault } = newVault();
  await vault.register('alice', 'secret123');
  const wrong = await vault.login('alice', 'nope-nope').catch((e) => e.message);
  const unknown = await vault.login('bob', 'nope-nope').catch((e) => e.message);
  assert.equal(wrong, unknown);
});

test('registration rules', async () => {
  const { vault } = newVault();
  await assert.rejects(vault.register('a!', 'secret123'), /Username/);
  await assert.rejects(vault.register('alice', '123'), /Password/);
});

test('passwords are stored only as a PBKDF2 hash', async () => {
  const { vault, backend } = newVault();
  await vault.register('alice', 'secret123');
  const stored = await backend.readText(['users.json']);
  assert.ok(!stored.includes('secret123'));
  assert.match(JSON.parse(stored).alice.hash, /^pbkdf2-sha256\$\d+\$[0-9a-f]+\$[0-9a-f]{64}$/);
});

test('password hashing round trip', async () => {
  const stored = await hashPassword('pa55word', 'abcd', 1000);
  assert.equal(await checkPassword('pa55word', stored), true);
  assert.equal(await checkPassword('pa55wordX', stored), false);
  assert.equal(await checkPassword('pa55word', 'garbage'), false);
});

// ------------------------------------------------------------------ files
test('save, list, read back, delete', async () => {
  const { vault } = newVault();
  const { key } = await vault.register('alice', 'secret123');
  await vault.save(key, new File(['hello'], 'notes.txt'));
  assert.deepEqual(plain(await vault.list(key)), [{ name: 'notes.txt', size: 5 }]);
  assert.equal(await (await vault.get(key, 'notes.txt')).text(), 'hello');
  await vault.remove(key, 'notes.txt');
  assert.deepEqual(await vault.list(key), []);
  await assert.rejects(vault.remove(key, 'notes.txt'), /not found/);
});

test('users never see each other\'s files', async () => {
  const { vault } = newVault();
  const alice = (await vault.register('alice', 'secret123')).key;
  const bob = (await vault.register('bob', 'secret123')).key;
  await vault.save(alice, new File(['private'], 'diary.txt'));
  assert.deepEqual(await vault.list(bob), []);
  assert.equal(await vault.get(bob, 'diary.txt'), null);
  await assert.rejects(vault.remove(bob, 'diary.txt'), /not found/);
});

test('file names are cleaned: no folders, no hidden files', () => {
  assert.equal(cleanFilename('../../etc/passwd'), 'passwd');
  assert.equal(cleanFilename('C:\\Users\\me\\photo 1.jpg'), 'photo_1.jpg');
  assert.equal(cleanFilename('.hidden'), 'hidden');
  assert.equal(cleanFilename('résumé.pdf'), 'resume.pdf');
  assert.equal(cleanFilename('...'), null);
  assert.equal(cleanFilename('a'.repeat(300)).length, 200);
});

// ------------------------------------------------------------------ limits
test('the per-user quota blocks files past the limit', async () => {
  const { vault } = newVault({ quota: 2 * MB });
  const { key } = await vault.register('alice', 'secret123');
  await vault.save(key, file('a.bin', 0.9 * MB));
  await vault.save(key, file('b.bin', 0.9 * MB));
  await assert.rejects(vault.save(key, file('c.bin', 0.9 * MB)), /Not enough space/);
  await vault.save(key, file('b.bin', 0.9 * MB));   // replacing only counts the new size
  await vault.remove(key, 'a.bin');                  // deleting frees space
  await vault.save(key, file('c.bin', 0.9 * MB));
});

test('the quota is per user', async () => {
  const { vault } = newVault({ quota: 1 * MB });
  const alice = (await vault.register('alice', 'secret123')).key;
  const bob = (await vault.register('bob', 'secret123')).key;
  await vault.save(alice, file('a.bin', 0.9 * MB));
  await vault.save(bob, file('b.bin', 0.9 * MB));
});

test('files being saved at the same time count against the quota', async () => {
  const { vault } = newVault({ quota: 1 * MB });
  const { key } = await vault.register('alice', 'secret123');
  const results = await Promise.allSettled([vault.save(key, file('a.bin', 0.6 * MB)), vault.save(key, file('b.bin', 0.6 * MB))]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
});

test('single files over the per-file limit are refused', async () => {
  const { vault } = newVault({ maxFile: 1 * MB });
  const { key } = await vault.register('alice', 'secret123');
  await assert.rejects(vault.save(key, file('big.bin', 2 * MB)), /Too large/);
});

// ------------------------------------------------------------------ delete account
test('deleting an account removes its files and the account, and nobody else\'s', async () => {
  const { vault } = newVault();
  const alice = (await vault.register('alice', 'secret123')).key;
  const bob = (await vault.register('bob', 'secret123')).key;
  await vault.save(alice, new File(['1'], 'a.txt'));
  await vault.save(alice, new File(['2'], 'b.txt'));
  await vault.save(bob, new File(['3'], 'keep.txt'));

  assert.deepEqual(await vault.deleteAccount(alice, 'secret123'), { deleted: 'alice', files: 2 });
  assert.equal(await vault.account(alice), null);
  assert.deepEqual(await vault.list(alice), []);
  await assert.rejects(vault.login('alice', 'secret123'), /Wrong username or password/);
  assert.deepEqual(plain(await vault.list(bob)), [{ name: 'keep.txt', size: 1 }]);
});

test('deleting an account needs the right password', async () => {
  const { vault } = newVault();
  const { key } = await vault.register('alice', 'secret123');
  await vault.save(key, new File(['1'], 'a.txt'));
  await assert.rejects(vault.deleteAccount(key, 'wrong-one'), /Wrong password/);
  assert.equal((await vault.list(key)).length, 1);
});

test('sizes are shown in readable units', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(5 * 1024 * MB), '5.0 GB');
});


// ------------------------------------------------------------------ sorting
test('files remember when they were saved', async () => {
  const { vault } = newVault();
  const { key } = await vault.register('alice', 'secret123');
  await vault.save(key, new File(['1'], 'first.txt'));
  await vault.save(key, new File(['2'], 'second.txt'));
  const [first, second] = await vault.list(key);
  assert.ok(second.modified > first.modified);
});

test('sorting: natural A-Z and Z-A, ignoring capitals', () => {
  const files = [{ name: 'photo10.jpg', size: 1 }, { name: 'Banana.txt', size: 1 }, { name: 'photo2.jpg', size: 1 }, { name: 'apple.pdf', size: 1 }];
  assert.deepEqual(sortFiles(files, 'name-asc').map((f) => f.name), ['apple.pdf', 'Banana.txt', 'photo2.jpg', 'photo10.jpg']);
  assert.deepEqual(sortFiles(files, 'name-desc').map((f) => f.name), ['photo10.jpg', 'photo2.jpg', 'Banana.txt', 'apple.pdf']);
});

test('sorting: by date and by size, ties broken by name', () => {
  const files = [
    { name: 'b.txt', size: 50, modified: 2000 },
    { name: 'a.txt', size: 50, modified: 3000 },
    { name: 'c.txt', size: 10, modified: 1000 },
  ];
  const names = (mode) => sortFiles(files, mode).map((f) => f.name);
  assert.deepEqual(names('newest'), ['a.txt', 'b.txt', 'c.txt']);
  assert.deepEqual(names('oldest'), ['c.txt', 'b.txt', 'a.txt']);
  assert.deepEqual(names('largest'), ['a.txt', 'b.txt', 'c.txt']);
  assert.deepEqual(names('smallest'), ['c.txt', 'a.txt', 'b.txt']);
  assert.deepEqual(names('unknown-mode'), ['a.txt', 'b.txt', 'c.txt']);  // falls back to A-Z
  assert.deepEqual(files.map((f) => f.name), ['b.txt', 'a.txt', 'c.txt']);  // original list untouched
});


// ------------------------------------------------------------------ app updates
const asset = (tag, repo = 'vivek1234-byte/FileUpload_Service') => ({
  name: 'vortex.apk', size: 3_100_000, digest: 'sha256:' + 'ab'.repeat(32),
  browser_download_url: `https://github.com/${repo}/releases/download/${tag}/vortex.apk`,
});
const release = (tag, extra = {}) => ({ tag_name: tag, assets: [asset(tag)], ...extra });

test('release tags map to build numbers', () => {
  assert.equal(releaseBuild('app-v1.0.13'), 13);
  assert.equal(releaseBuild('app-v2.1.140'), 140);
  assert.equal(releaseBuild('v1.0.13'), null);
  assert.equal(releaseBuild(undefined), null);
});

test('an update is offered only when a newer build exists', () => {
  const releases = [release('app-v1.0.12'), release('app-v1.0.14'), release('app-v1.0.13')];
  const update = newestRelease(releases, 12);
  assert.equal(update.build, 14);
  assert.equal(update.version, '1.0.14');
  assert.match(update.url, /app-v1\.0\.14\/vortex\.apk$/);
  assert.equal(newestRelease(releases, 14), null);   // already up to date
  assert.equal(newestRelease(releases, '14'), null); // build numbers may arrive as text
  assert.equal(newestRelease([], 1), null);
  assert.equal(newestRelease({ message: 'rate limited' }, 1), null);
});

test('drafts, pre-releases, missing apks and other repositories are ignored', () => {
  const releases = [
    release('app-v1.0.20', { draft: true }),
    release('app-v1.0.19', { prerelease: true }),
    { tag_name: 'app-v1.0.18', assets: [] },
    { tag_name: 'app-v1.0.17', assets: [asset('app-v1.0.17', 'someone-else/FileUpload_Service')] },
    release('app-v1.0.13'),
  ];
  assert.equal(newestRelease(releases, 12).build, 13);
});


// ------------------------------------------------------------------ preview
test('preview picks the right viewer by extension', () => {
  assert.equal(previewKind('Trip.JPG'), 'image');
  assert.equal(previewKind('lecture.mp4'), 'video');
  assert.equal(previewKind('song.mp3'), 'audio');
  assert.equal(previewKind('resume.pdf'), 'pdf');
  assert.equal(previewKind('notes.txt'), 'text');
  assert.equal(previewKind('data.csv'), 'text');
  assert.equal(previewKind('report.docx'), null);   // no built-in viewer
  assert.equal(previewKind('archive.zip'), null);
  assert.equal(previewKind('README'), null);        // no extension
});


test('the update carries the GitHub checksum so the download can be verified', () => {
  const update = newestRelease([release('app-v1.0.20')], 19);
  assert.equal(update.sha256, 'ab'.repeat(32));
  const noDigest = newestRelease([{ tag_name: 'app-v1.0.21', assets: [{ ...asset('app-v1.0.21'), digest: undefined }] }], 19);
  assert.equal(noDigest.sha256, null);
});


// ------------------------------------------------------------------ rename
test('rename keeps the content and date, and cleans the new name', async () => {
  const { vault } = newVault();
  const { key } = await vault.register('alice', 'secret123');
  await vault.save(key, new File(['hello'], 'old.txt'));
  const before = (await vault.list(key))[0];
  assert.equal(await vault.rename(key, 'old.txt', 'My notes.txt'), 'My_notes.txt');
  const after = await vault.list(key);
  assert.deepEqual(after.map((f) => f.name), ['My_notes.txt']);
  assert.equal(after[0].modified, before.modified);
  assert.equal(await (await vault.get(key, 'My_notes.txt')).text(), 'hello');
});

test('rename never overwrites, refuses bad names and missing files', async () => {
  const { vault } = newVault();
  const { key } = await vault.register('alice', 'secret123');
  await vault.save(key, new File(['1'], 'a.txt'));
  await vault.save(key, new File(['2'], 'b.txt'));
  await assert.rejects(vault.rename(key, 'a.txt', 'B.TXT'), /already exists/);
  await assert.rejects(vault.rename(key, 'a.txt', '...'), /not allowed/);
  await assert.rejects(vault.rename(key, 'nope.txt', 'c.txt'), /not found/);
  assert.equal(await vault.rename(key, 'a.txt', 'a.txt'), 'a.txt');   // same name: nothing to do
  assert.deepEqual((await vault.list(key)).map((f) => f.name), ['a.txt', 'b.txt']);
});

test('rename only touches the signed-in user', async () => {
  const { vault } = newVault();
  const alice = (await vault.register('alice', 'secret123')).key;
  const bob = (await vault.register('bob', 'secret123')).key;
  await vault.save(bob, new File(['x'], 'shared.txt'));
  await assert.rejects(vault.rename(alice, 'shared.txt', 'mine.txt'), /not found/);
  assert.deepEqual((await vault.list(bob)).map((f) => f.name), ['shared.txt']);
});

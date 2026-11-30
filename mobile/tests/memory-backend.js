// In-memory stand-in for the phone's storage (same methods as www/storage-opfs.js).
export function memoryBackend() {
  const files = new Map(); // "a/b/c" -> Uint8Array
  const times = new Map(); // "a/b/c" -> last modified (ms)
  let clock = 1_700_000_000_000;
  const key = (path) => path.join('/');

  return {
    files,
    async readText(path) {
      const data = files.get(key(path));
      return data ? new TextDecoder().decode(data) : null;
    },
    async writeText(path, text) {
      files.set(key(path), new TextEncoder().encode(text));
    },
    async list(path) {
      const prefix = key(path) + '/';
      return [...files]
        .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
        .map(([k, v]) => ({ name: k.slice(prefix.length), size: v.length, modified: times.get(k) }));
    },
    async writeFile(path, file, onProgress) {
      const data = new Uint8Array(await file.arrayBuffer());
      files.set(key(path), data);
      times.set(key(path), clock += 1000);  // each save is one second later
      onProgress?.(1);
      return data.length;
    },
    async getFile(path) {
      const data = files.get(key(path));
      return data ? new File([data], path.at(-1)) : null;
    },
    async remove(path) {
      return files.delete(key(path));
    },
    async rename(from, to) {
      const data = files.get(key(from));
      if (!data) throw new Error('File not found');
      files.set(key(to), data);
      times.set(key(to), times.get(key(from)));
      files.delete(key(from));
      times.delete(key(from));
    },
    async removeDir(path) {
      const prefix = key(path) + '/';
      for (const k of [...files.keys()]) if (k.startsWith(prefix)) files.delete(k);
    },
  };
}

// In-memory stand-in for the phone's storage (same methods as www/storage-opfs.js).
export function memoryBackend() {
  const files = new Map(); // "a/b/c" -> Uint8Array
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
        .map(([k, v]) => ({ name: k.slice(prefix.length), size: v.length }));
    },
    async writeFile(path, file, onProgress) {
      const data = new Uint8Array(await file.arrayBuffer());
      files.set(key(path), data);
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
    async removeDir(path) {
      const prefix = key(path) + '/';
      for (const k of [...files.keys()]) if (k.startsWith(prefix)) files.delete(k);
    },
  };
}

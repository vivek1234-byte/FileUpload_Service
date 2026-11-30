// Storage on the phone: the Origin Private File System (OPFS) of the app's WebView.
// Android keeps it inside the app's private storage (/data/data/app.vortex.files/...),
// so files stay on the phone, need no permission, and are removed only if the app is uninstalled.
// Files are written in chunks straight to disk, so even 200 MB files don't fill the memory.

const CHUNK = 4 * 1024 * 1024;

async function root() {
  const opfs = await navigator.storage.getDirectory();
  return opfs.getDirectoryHandle('vortex', { create: true });
}

async function dirAt(path, create) {
  let dir = await root();
  for (const part of path) {
    try {
      dir = await dir.getDirectoryHandle(part, { create });
    } catch (err) {
      if (err.name === 'NotFoundError' || err.name === 'TypeMismatchError') return null;
      throw err;
    }
  }
  return dir;
}

async function fileHandle(path, create) {
  const dir = await dirAt(path.slice(0, -1), create);
  if (!dir) return null;
  try {
    return await dir.getFileHandle(path.at(-1), { create });
  } catch (err) {
    if (err.name === 'NotFoundError' || err.name === 'TypeMismatchError') return null;
    throw err;
  }
}

export const opfsBackend = {
  async readText(path) {
    const handle = await fileHandle(path, false);
    return handle ? (await handle.getFile()).text() : null;
  },

  async writeText(path, text) {
    const handle = await fileHandle(path, true);
    const out = await handle.createWritable();  // written to a temporary copy, swapped in on close
    await out.write(text);
    await out.close();
  },

  async list(path) {
    const dir = await dirAt(path, false);
    if (!dir) return [];
    const files = [];
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind !== 'file') continue;
      const file = await handle.getFile();
      files.push({ name, size: file.size, modified: file.lastModified });
    }
    return files;
  },

  async writeFile(path, file, onProgress) {
    const handle = await fileHandle(path, true);
    const out = await handle.createWritable();
    try {
      for (let pos = 0; pos < file.size; pos += CHUNK) {
        await out.write(await file.slice(pos, pos + CHUNK).arrayBuffer());
        onProgress?.(Math.min(pos + CHUNK, file.size) / (file.size || 1));
      }
      await out.close();
    } catch (err) {
      await out.abort().catch(() => {});  // the old version (if any) stays as it was
      throw err;
    }
    onProgress?.(1);
    return (await handle.getFile()).size;
  },

  async getFile(path) {
    const handle = await fileHandle(path, false);
    return handle ? handle.getFile() : null;
  },

  async remove(path) {
    const dir = await dirAt(path.slice(0, -1), false);
    if (!dir) return false;
    try {
      await dir.removeEntry(path.at(-1));
      return true;
    } catch (err) {
      if (err.name === 'NotFoundError') return false;
      throw err;
    }
  },

  // Same folder rename. Uses OPFS move() when available, otherwise copies and deletes the old file.
  async rename(from, to) {
    const handle = await fileHandle(from, false);
    if (!handle) throw new Error('File not found');
    if (typeof handle.move === 'function') {
      await handle.move(to.at(-1));
      return;
    }
    const file = await handle.getFile();
    await this.writeFile(to, file);
    await this.remove(from);
  },

  async removeDir(path) {
    const parent = await dirAt(path.slice(0, -1), false);
    if (!parent) return;
    try {
      await parent.removeEntry(path.at(-1), { recursive: true });
    } catch (err) {
      if (err.name !== 'NotFoundError') throw err;
    }
  },
};

// Free space the app may still use on this phone (an estimate from Android).
export async function phoneSpace() {
  try {
    const { quota, usage } = await navigator.storage.estimate();
    return { free: Math.max(quota - usage, 0), usage };
  } catch {
    return null;
  }
}

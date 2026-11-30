// "Download" on the phone: copy a file from the app's private storage to Documents/VORTEX,
// where the Files app, the gallery and other apps can open it.
// Uses Capacitor's Filesystem plugin, written in chunks so large files don't fill the memory.
// In an ordinary browser (for testing on the laptop) it falls back to a normal download.

const CHUNK = 3 * 1024 * 1024;
const FOLDER = 'VORTEX';

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

// report.pdf -> report (1).pdf -> report (2).pdf ... so nothing in Documents is overwritten
async function freeName(fs, name) {
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 0; n < 1000; n++) {
    const candidate = n ? `${base} (${n})${ext}` : name;
    try {
      await fs.stat({ path: `${FOLDER}/${candidate}`, directory: 'DOCUMENTS' });
    } catch {
      return candidate; // doesn't exist yet
    }
  }
  return `${base}-${Date.now()}${ext}`;
}

async function writeChunks(fs, path, file, onProgress) {
  if (file.size === 0) {
    await fs.writeFile({ path, data: '', directory: 'DOCUMENTS', recursive: true });
    return;
  }
  for (let pos = 0; pos < file.size; pos += CHUNK) {
    const data = toBase64(await file.slice(pos, pos + CHUNK).arrayBuffer());
    if (pos === 0) await fs.writeFile({ path, data, directory: 'DOCUMENTS', recursive: true });
    else await fs.appendFile({ path, data, directory: 'DOCUMENTS' });
    onProgress?.(Math.min(pos + CHUNK, file.size) / file.size);
  }
}

export function isPhoneApp() {
  return Boolean(window.Capacitor?.isNativePlatform?.());
}

// Returns where the copy was saved, for the message shown to the user.
export async function exportFile(file, name, onProgress) {
  if (!isPhoneApp()) {
    const url = URL.createObjectURL(file);
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return 'your Downloads folder';
  }

  const fs = window.Capacitor.Plugins.Filesystem;
  const target = await freeName(fs, name);
  const path = `${FOLDER}/${target}`;
  try {
    await writeChunks(fs, path, file, onProgress);
  } catch (err) {
    // Android 10 and older need the storage permission; ask once and try again.
    const asked = await fs.requestPermissions().catch(() => null);
    if (asked?.publicStorage !== 'granted') throw new Error('Storage permission was not given');
    await writeChunks(fs, path, file, onProgress);
  }
  return `Documents/${FOLDER}/${target}`;
}

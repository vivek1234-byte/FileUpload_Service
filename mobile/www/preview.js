// In-app preview: images, video, audio, text and PDF, straight from the phone's storage.
// Nothing leaves the phone: files are shown from local blob: URLs, PDFs are drawn by pdf.js bundled in the app.
import { previewKind } from './core.js';

const TEXT_LIMIT = 2 * 1024 * 1024; // show at most the first 2 MB of a text file
let session = 0;                     // bumps on every open/close, so a slow PDF stops drawing when closed
let urls = [];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function blobUrl(file) {
  const url = URL.createObjectURL(file);
  urls.push(url);
  return url;
}

export function closePreview(body) {
  session++;
  body.querySelectorAll('video, audio').forEach((m) => m.pause());
  body.replaceChildren();
  urls.forEach((u) => URL.revokeObjectURL(u));
  urls = [];
}

function message(body, title, text) {
  const box = el('div', 'pv-message');
  box.append(el('b', null, title), el('p', 'muted', text));
  body.replaceChildren(box);
}

// Fills `body` with a preview of `file`. Returns false if this type has no viewer.
export async function showPreview(file, name, body) {
  const mine = ++session;
  const kind = previewKind(name);
  body.replaceChildren(el('div', 'pv-loading', 'Opening…'));
  const failed = () => mine === session && message(body, 'Can\'t preview this file', 'It may be damaged or in a format this phone can\'t play. Use Save to phone and open it with another app.');

  if (kind === 'image') {
    const img = el('img', 'pv-image');
    img.alt = name;
    img.onerror = failed;
    img.src = blobUrl(file);
    body.replaceChildren(img);
  } else if (kind === 'video' || kind === 'audio') {
    const media = el(kind, `pv-${kind}`);
    media.controls = true;
    media.preload = 'metadata';
    media.onerror = failed;
    media.src = blobUrl(file);
    body.replaceChildren(media);
  } else if (kind === 'text') {
    const text = await file.slice(0, TEXT_LIMIT).text();
    if (mine !== session) return true;
    const pre = el('pre', 'pv-text', text);
    body.replaceChildren(pre);
    if (file.size > TEXT_LIMIT) body.append(el('p', 'pv-note muted', 'Showing the first 2 MB. Save to phone to see the whole file.'));
  } else if (kind === 'pdf') {
    await showPdf(file, body, mine).catch(failed);
  } else {
    return false;
  }
  return true;
}

// PDF: pages are drawn one at a time as they scroll into view, so big documents open quickly.
async function showPdf(file, body, mine) {
  const pdfjs = await import('./vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  if (mine !== session) return doc.destroy();

  const pages = el('div', 'pv-pdf');
  const count = el('p', 'pv-note muted', `${doc.numPages} page${doc.numPages === 1 ? '' : 's'}`);
  body.replaceChildren(count, pages);
  const width = Math.min(body.clientWidth - 24, 900);
  const ratio = Math.min(window.devicePixelRatio || 1, 2);

  const draw = async (holder) => {
    if (holder.dataset.drawn || mine !== session) return;
    holder.dataset.drawn = '1';
    const page = await doc.getPage(Number(holder.dataset.page));
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: (width / base.width) * ratio });
    const canvas = el('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    canvas.style.width = `${width}px`;
    await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
    if (mine === session) holder.replaceChildren(canvas);
  };

  const seen = new IntersectionObserver((entries) => {
    entries.filter((e) => e.isIntersecting).forEach((e) => { seen.unobserve(e.target); draw(e.target).catch(() => {}); });
  }, { root: body, rootMargin: '600px 0px' });

  const first = await doc.getPage(1);
  const v = first.getViewport({ scale: 1 });
  for (let n = 1; n <= doc.numPages; n++) {
    const holder = el('div', 'pv-page');
    holder.dataset.page = String(n);
    holder.style.width = `${width}px`;
    holder.style.aspectRatio = `${v.width} / ${v.height}`;  // placeholder size until drawn
    pages.append(holder);
    seen.observe(holder);
  }
}

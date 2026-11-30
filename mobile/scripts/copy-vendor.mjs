// Copies the pdf.js viewer files into www/vendor so the app can show PDFs offline.
// Run by `npm run vendor` (the Docker build does this automatically).
import { copyFileSync, mkdirSync } from 'node:fs';
const from = 'node_modules/pdfjs-dist';
const to = 'www/vendor/pdfjs';
mkdirSync(to, { recursive: true });
for (const file of ['build/pdf.min.mjs', 'build/pdf.worker.min.mjs', 'LICENSE']) {
  copyFileSync(`${from}/${file}`, `${to}/${file.split('/').pop()}`);
}
console.log('pdf.js copied to', to);

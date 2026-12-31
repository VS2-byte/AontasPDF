import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');

// 1. Copy PDF.js offline assets (worker, cmaps, standard_fonts, wasm, iccs)
const pdfjsDir = path.join(rootDir, 'node_modules', 'pdfjs-dist');
const targetPdfjsDir = path.join(publicDir, 'pdfjs');

fs.mkdirSync(targetPdfjsDir, { recursive: true });
fs.copyFileSync(
  path.join(pdfjsDir, 'build', 'pdf.worker.min.mjs'),
  path.join(publicDir, 'pdf.worker.min.mjs')
);

for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  const src = path.join(pdfjsDir, folder);
  const dest = path.join(targetPdfjsDir, folder);
  if (fs.existsSync(src)) {
    fs.cpSync(src, dest, { recursive: true, force: true });
  }
}

// 2. Copy Tesseract.js offline OCR assets (worker, LSTM WASM cores, ita + eng language data)
const tesseractDir = path.join(rootDir, 'node_modules', 'tesseract.js');
const tesseractCoreDir = path.join(rootDir, 'node_modules', 'tesseract.js-core');
const targetTessDir = path.join(publicDir, 'tesseract');
const targetLangDir = path.join(targetTessDir, 'lang-data');

fs.mkdirSync(targetLangDir, { recursive: true });

if (fs.existsSync(path.join(tesseractDir, 'dist', 'worker.min.js'))) {
  fs.copyFileSync(
    path.join(tesseractDir, 'dist', 'worker.min.js'),
    path.join(targetTessDir, 'worker.min.js')
  );
}
if (fs.existsSync(path.join(tesseractDir, 'dist', 'worker.min.js.LICENSE.txt'))) {
  fs.copyFileSync(
    path.join(tesseractDir, 'dist', 'worker.min.js.LICENSE.txt'),
    path.join(targetTessDir, 'worker.min.js.LICENSE.txt')
  );
}

const coreFiles = [
  'tesseract-core-lstm.wasm.js',
  'tesseract-core-lstm.wasm',
  'tesseract-core-simd-lstm.wasm.js',
  'tesseract-core-simd-lstm.wasm',
  'tesseract-core-relaxedsimd-lstm.wasm.js',
  'tesseract-core-relaxedsimd-lstm.wasm',
  'LICENSE',
];
for (const cf of coreFiles) {
  const src = path.join(tesseractCoreDir, cf);
  if (fs.existsSync(src)) {
    const destName = cf === 'LICENSE' ? 'LICENSE_TESSERACT_CORE' : cf;
    fs.copyFileSync(src, path.join(targetTessDir, destName));
  }
}

for (const lang of ['ita', 'eng']) {
  const langSrc = path.join(
    rootDir,
    'node_modules',
    '@tesseract.js-data',
    lang,
    '4.0.0_best_int',
    `${lang}.traineddata.gz`
  );
  if (fs.existsSync(langSrc)) {
    fs.copyFileSync(langSrc, path.join(targetLangDir, `${lang}.traineddata.gz`));
  }
}

console.log('[copy-pdfjs-assets] Copied PDF.js and Tesseract.js (ita+eng) offline assets to public/');

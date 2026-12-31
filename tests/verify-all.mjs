import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const rootDir = path.resolve(import.meta.dirname, '..');
const outFile = path.join(rootDir, '.tmp-verify-all.mjs');

try {
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'tests', 'app-tests.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: outFile,
    external: ['pdf-lib', 'pdfjs-dist', 'pdfjs-dist/*', 'jszip', 'mammoth', 'xlsx', '@pdfsmaller/pdf-encrypt', 'tesseract.js'],
  });

  execFileSync(process.execPath, [outFile], { stdio: 'inherit' });
} finally {
  if (fs.existsSync(outFile)) {
    fs.unlinkSync(outFile);
  }
}

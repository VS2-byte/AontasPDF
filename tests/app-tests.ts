import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';

// App functions under test
import { mergeAndConvertFiles, detectFileCategory } from '../src/utils/fileConverter';
import { exportAnnotatedPDF, reorganizePDF, extractTextFromPDF } from '../src/utils/pdfModifier';
import { convertFileToLocalPreview } from '../src/utils/localDocumentPreview';
import {
  FULL_FRAME_CORNERS,
  detectDocumentCornersFromPixels,
  isAbortError,
  isFullFrameCorners,
  registerSourcePdfBuffer,
  scannedPagesToPdf,
  warpAndFilterPixels,
  type ScannedPage,
} from '../src/utils/scannerEngine';
import type { ConversionOptions, ProcessFileItem } from '../src/types';

const rootDir = path.resolve(process.cwd());

// Minimal 1x1 black PNG for Node canvas mock used by exportAnnotatedPDF redaction
const BLACK_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function installMinimalDomForNode() {
  if (typeof globalThis.document === 'undefined') {
    (globalThis as any).document = {
      createElement: (tag: string) => {
        if (tag === 'canvas') {
          const canvasObj: any = {
            width: 0,
            height: 0,
            toDataURL: () => BLACK_PNG_DATA_URL,
          };
          canvasObj.getContext = () => {
            const baseCtx: any = {
              canvas: canvasObj,
              fillStyle: '#000000',
              strokeStyle: '#000000',
              lineWidth: 1,
              font: '10px sans-serif',
              getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
              measureText: () => ({ width: 10 }),
            };
            return new Proxy(baseCtx, {
              get(target, prop) {
                if (prop in target) return target[prop];
                return () => {};
              },
            });
          };
          return canvasObj;
        }
        return {};
      },
    };
  }
}

function makeDefaultOptions(overrides: Partial<ConversionOptions> = {}): ConversionOptions {
  return {
    outputFileName: 'test-output.pdf',
    quality: {
      preset: 'screen-150',
      dpi: 150,
      jpegQuality: 0.85,
      colorSpace: 'rgb',
      optimizeImages: true,
    },
    security: {
      enabled: false,
      userPassword: '',
      ownerPassword: '',
      allowPrinting: true,
      allowCopying: true,
      allowModifying: false,
    },
    watermark: {
      enabled: false,
      text: '',
      opacity: 0.25,
      fontSize: 40,
      rotation: 45,
      color: '#E11D48',
      layout: 'center',
    },
    pageNumber: {
      enabled: false,
      format: 'page_of_total',
      position: 'bottom-center',
      fontSize: 9,
    },
    pageSize: 'a4',
    pageOrientation: 'portrait',
    margins: 'standard',
    stripMetadata: true,
    ...overrides,
  };
}

async function testNoNetworkCalls() {
  const sourceDirs = [
    path.join(rootDir, 'src'),
    path.join(rootDir, 'electron'),
  ];
  const forbidden =
    /\b(fetch\s*\(|new\s+XMLHttpRequest|new\s+WebSocket|navigator\.sendBeacon|@google\/genai|generativelanguage\.googleapis\.com|unpkg\.com)\b/i;

  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) {
        const content = fs.readFileSync(full, 'utf8');
        assert.equal(forbidden.test(content), false, `Found forbidden network/API pattern in ${full}`);
      }
    }
  }
  for (const d of sourceDirs) walk(d);

  console.log('PASS [source scan]: Zero network calls in src/ and electron/');
}

async function testAes256EncryptionViaApp() {
  const txtFile = new File(['Documento riservato AontasPDF AES-256'], 'segreto.txt', {
    type: 'text/plain',
  });
  const item: ProcessFileItem = {
    id: 't-1',
    file: txtFile,
    name: txtFile.name,
    size: txtFile.size,
    type: txtFile.type,
    extension: 'TXT',
    category: detectFileCategory(txtFile),
    status: 'ready',
  };

  const result = await mergeAndConvertFiles(
    [item],
    makeDefaultOptions({
      security: {
        enabled: true,
        userPassword: 'PasswordAES256!',
        ownerPassword: 'OwnerAES256!',
        allowPrinting: true,
        allowCopying: false,
        allowModifying: false,
      },
    })
  );

  // Verify /Encrypt dictionary uses AES-256 (/V 5, /R 6, /CFM /AESV3)
  const rawLatin1 = Buffer.from(result.pdfBytes).toString('latin1');
  assert.ok(rawLatin1.includes('/Encrypt'), 'Missing /Encrypt dictionary');
  assert.ok(rawLatin1.includes('/V 5'), 'Expected /V 5 for AES-256');
  assert.ok(rawLatin1.includes('/R 6'), 'Expected /R 6 for AES-256');
  assert.ok(rawLatin1.includes('/AESV3'), 'Expected /CFM /AESV3 for AES-256');

  // Verify opening without password / wrong password fails, and right password succeeds
  await assert.rejects(
    async () => {
      await pdfjsLib.getDocument({ data: result.pdfBytes.slice() }).promise;
    },
    (err: any) => err.name === 'PasswordException'
  );

  await assert.rejects(
    async () => {
      await pdfjsLib.getDocument({ data: result.pdfBytes.slice(), password: 'wrong' }).promise;
    },
    (err: any) => err.name === 'PasswordException'
  );

  const unlocked = await pdfjsLib.getDocument({
    data: result.pdfBytes.slice(),
    password: 'PasswordAES256!',
  }).promise;
  const extracted = await extractTextFromPDF(unlocked);
  assert.ok(
    extracted[0].text.includes('Documento riservato AontasPDF AES-256'),
    'Decrypted text mismatch'
  );
  console.log('PASS [mergeAndConvertFiles + encryptPdfBytes]: AES-256 (/V 5 /R 6 /AESV3) verified');
}

async function testHardRedactionViaApp() {
  installMinimalDomForNode();

  const srcDoc = await PDFDocument.create();
  const p = srcDoc.addPage([400, 200]);
  p.drawText('SEGRETO_CF_RSSMRA80A01H501U', { x: 40, y: 100, size: 16, color: rgb(0, 0, 0) });
  const srcBytes = await srcDoc.save();

  // Call the real app function exportAnnotatedPDF with a redact annotation
  const redactedBytes = await exportAnnotatedPDF(srcBytes.buffer.slice(0) as ArrayBuffer, {
    1: [
      {
        id: 'red-1',
        type: 'redact',
        pageNumber: 1,
        x: 30,
        y: 70,
        width: 300,
        height: 40,
        strokeWidth: 1,
        color: '#000000',
        opacity: 1,
        timestamp: Date.now(),
      },
    ],
  });

  const rawLatin1 = Buffer.from(redactedBytes).toString('latin1');
  assert.equal(
    rawLatin1.includes('SEGRETO_CF_RSSMRA80A01H501U'),
    false,
    'Redacted text must not exist in exported PDF bytes'
  );

  const loaded = await pdfjsLib.getDocument({ data: redactedBytes.slice() }).promise;
  const extracted = await extractTextFromPDF(loaded);
  assert.equal(extracted[0].text.trim(), '', 'Redacted page must yield zero extractable text');
  console.log('PASS [exportAnnotatedPDF + extractTextFromPDF]: Hard redaction leaves zero extractable text');
}

async function testOver40PagesViaApp() {
  const srcDoc = await PDFDocument.create();
  for (let i = 1; i <= 45; i++) {
    srcDoc.addPage([300, 300]).drawText(`Pagina ${i}`);
  }
  const srcBytes = await srcDoc.save();

  const ops = Array.from({ length: 45 }, (_, idx) => ({
    originalIndex: idx,
    rotation: idx === 0 ? 90 : 0,
  }));

  const outBytes = await reorganizePDF(srcBytes.buffer.slice(0) as ArrayBuffer, ops);
  const finalDoc = await PDFDocument.load(outBytes);
  assert.equal(finalDoc.getPageCount(), 45, 'Expected all 45 pages to be preserved');
  console.log('PASS [reorganizePDF]: All 45 pages preserved (> 40 pages)');
}

async function testLegacyDocPptRejectedAndOdtOdpViaApp() {
  const docFile = new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], 'legacy.doc', {
    type: 'application/msword',
  });
  const docItem: ProcessFileItem = {
    id: 'doc-1',
    file: docFile,
    name: docFile.name,
    size: docFile.size,
    type: docFile.type,
    extension: 'DOC',
    category: 'document',
    status: 'ready',
  };
  const docRes = await mergeAndConvertFiles([docItem], makeDefaultOptions());
  assert.equal(docRes.processedCount, 0);
  assert.equal(docRes.errors.length, 1);
  assert.ok(docRes.errors[0].error.includes('.DOCX'), 'Expected .DOCX suggestion for .doc');

  await assert.rejects(
    async () => {
      const pptFile = new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], 'legacy.ppt', {
        type: 'application/vnd.ms-powerpoint',
      });
      await convertFileToLocalPreview(pptFile);
    },
    (err: any) => err.message.includes('.PPTX')
  );

  // Test ODP via convertFileToLocalPreview
  const odpZip = new JSZip();
  odpZip.file(
    'content.xml',
    '<office:document-content><office:body><office:presentation><draw:page><text:p>Slide ODP Reale</text:p></draw:page></office:presentation></office:body></office:document-content>'
  );
  const odpBuf = await odpZip.generateAsync({ type: 'uint8array' });
  const odpFile = new File([odpBuf.slice().buffer], 'test.odp', {
    type: 'application/vnd.oasis.opendocument.presentation',
  });
  const odpPreview = await convertFileToLocalPreview(odpFile);
  assert.ok(odpPreview.pages.length >= 1);
  console.log('PASS [mergeAndConvertFiles + convertFileToLocalPreview]: Legacy DOC/PPT rejected with DOCX/PPTX hint; ODP supported');
}

await testNoNetworkCalls();
await testAes256EncryptionViaApp();
await testHardRedactionViaApp();
await testOver40PagesViaApp();
await testLegacyDocPptRejectedAndOdtOdpViaApp();
await testScannerEngineOfflineAndSafety();
await testUiRedesignSourceRules();
console.log('ALL APP VERIFICATION TESTS PASSED');

async function testUiRedesignSourceRules() {
  const srcDir = path.join(rootDir, 'src');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(tsx|css)$/.test(entry.name)) files.push(full);
    }
  };
  walk(srcDir);

  for (const f of files) {
    const content = fs.readFileSync(f, 'utf8');
    assert.equal(/Nessun limite|Senza limiti|Illimitat/i.test(content), false, `"Nessun limite" claim found in ${f}`);
    assert.equal(/bg-gradient-|backdrop-blur|shadow-rose|shadow-emerald|shadow-2xl|shadow-xl/.test(content), false, `Gradient/glow class found in ${f}`);
  }

  const navbar = fs.readFileSync(path.join(srcDir, 'components', 'Navbar.tsx'), 'utf8');
  assert.ok(navbar.includes('Crediti'), 'Missing Crediti section');
  assert.ok(navbar.includes('VS2-byte &amp; G.P'), 'Missing exact credits text VS2-byte & G.P');
  for (const label of ['Unisci', 'Lettore', 'Scansiona', 'Anteprima', 'Strumenti']) {
    assert.ok(navbar.includes(`label: '${label}'`), `Sidebar entry missing: ${label}`);
  }

  const css = fs.readFileSync(path.join(srcDir, 'index.css'), 'utf8');
  assert.ok(css.includes(':root[data-theme="light"]') && css.includes(':root[data-theme="dark"]'), 'Both themes must be defined');
  console.log('PASS [UI redesign]: sidebar, Crediti, no GB-limit claim, no gradients/glows, light+dark themes');
}

async function testScannerEngineOfflineAndSafety() {
  // 1. Verify all offline Tesseract OCR assets are bundled locally
  const requiredOcrFiles = [
    'public/tesseract/worker.min.js',
    'public/tesseract/tesseract-core-lstm.wasm',
    'public/tesseract/tesseract-core-simd-lstm.wasm',
    'public/tesseract/lang-data/ita.traineddata.gz',
    'public/tesseract/lang-data/eng.traineddata.gz',
  ];
  for (const rel of requiredOcrFiles) {
    assert.ok(fs.existsSync(path.join(rootDir, rel)), `Missing offline OCR asset: ${rel}`);
  }

  // 2. Clear white document on dark desk -> confident = true, corners inside frame
  const w = 120;
  const h = 160;
  const clearImg = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const insideDoc = x >= 20 && x <= 98 && y >= 24 && y <= 136;
      const val = insideDoc ? 245 : 30;
      clearImg[idx] = val;
      clearImg[idx + 1] = val;
      clearImg[idx + 2] = val;
      clearImg[idx + 3] = 255;
    }
  }
  const confidentDet = detectDocumentCornersFromPixels(clearImg, w, h);
  assert.equal(confidentDet.confident, true, 'Clear document borders should be confident');
  assert.equal(isFullFrameCorners(confidentDet.corners), false, 'Clear inset doc should detect crop corners');

  // 3. Low-contrast / uncertain image -> confident = false, MUST NOT crop (FULL_FRAME_CORNERS)
  const uncertainImg = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h * 4; i += 4) {
    uncertainImg[i] = 200;
    uncertainImg[i + 1] = 198;
    uncertainImg[i + 2] = 195;
    uncertainImg[i + 3] = 255;
  }
  const uncertainDet = detectDocumentCornersFromPixels(uncertainImg, w, h);
  assert.equal(uncertainDet.confident, false, 'Uncertain borders must report confident=false');
  assert.ok(
    isFullFrameCorners(uncertainDet.corners),
    'Uncertain borders must NOT crop (must return FULL_FRAME_CORNERS)'
  );

  // 4. Test all 4 filters + perspective warp
  for (const filter of ['original', 'magic', 'bw', 'grayscale'] as const) {
    const warped = warpAndFilterPixels(clearImg, w, h, confidentDet.corners, filter);
    assert.ok(warped.width > 50 && warped.height > 80, `Invalid warped size for filter ${filter}`);
  }

  // 5. Test digital PDF preservation (never turned into image without consent) + 105-page export & cancellation
  const digitalDoc = await PDFDocument.create();
  digitalDoc.addPage([400, 400]).drawText('TESTO_DIGITALE_ORIGINALE_INTATTO', {
    x: 20,
    y: 200,
    size: 12,
  });
  const digitalBytes = await digitalDoc.save();
  const bufId = registerSourcePdfBuffer(digitalBytes);

  const dummyPngBytes = Uint8Array.from(
    atob(BLACK_PNG_DATA_URL.split(',')[1]),
    (c) => c.charCodeAt(0)
  );
  const dummyBlob = new Blob([dummyPngBytes], { type: 'image/png' });

  const preservedPage: ScannedPage = {
    id: 'dig-1',
    sourceFileName: 'contratto.pdf',
    sourcePageNumber: 1,
    sourceType: 'pdf',
    originalBlob: dummyBlob,
    originalUrl: '',
    processedBlob: dummyBlob,
    processedUrl: '',
    thumbUrl: '',
    processedWidth: 400,
    processedHeight: 400,
    corners: FULL_FRAME_CORNERS,
    detectedCorners: FULL_FRAME_CORNERS,
    uncertainBorders: false,
    isCropped: false,
    filter: 'original',
    rotation: 0,
    brightness: 0,
    contrast: 0,
    hasDigitalText: true,
    preserveOriginalPdfPage: true,
    sourcePdfBufferId: bufId,
  };

  const exportedWithDigital = await scannedPagesToPdf([preservedPage], 'a4');
  const loadedDigital = await pdfjsLib.getDocument({ data: exportedWithDigital.slice() }).promise;
  const extractedDigital = await extractTextFromPDF(loadedDigital);
  assert.ok(
    extractedDigital[0].text.includes('TESTO_DIGITALE_ORIGINALE_INTATTO'),
    'Digital PDF page must preserve original vector text without rasterizing'
  );

  // 6. Test 105-page batch export + instant AbortController cancellation
  const manyPages: ScannedPage[] = Array.from({ length: 105 }, (_, idx) => ({
    ...preservedPage,
    id: `p-${idx}`,
    preserveOriginalPdfPage: false,
    hasDigitalText: false,
    ocrText: idx === 0 ? 'TESTO_OCR_RICERCABILE' : undefined,
  }));

  const exported105 = await scannedPagesToPdf(manyPages, 'a4', { embedOcrText: true });
  const loaded105 = await pdfjsLib.getDocument({ data: exported105.slice() }).promise;
  assert.equal(loaded105.numPages, 105, 'Expected all 105 scanned pages to export cleanly');
  const page1Ocr = await extractTextFromPDF(loaded105);
  assert.ok(page1Ocr[0].text.includes('TESTO_OCR_RICERCABILE'), 'Searchable OCR layer missing');

  const abortedCtrl = new AbortController();
  abortedCtrl.abort();
  await assert.rejects(
    async () => {
      await scannedPagesToPdf(manyPages, 'a4', { signal: abortedCtrl.signal });
    },
    (err: unknown) => isAbortError(err),
    'Aborted scan export must throw AbortError immediately'
  );

  console.log('PASS [scannerEngine]: Corner certainty, 4 filters, digital PDF protection, OCR layer, 105 pages & cancel verified');
}

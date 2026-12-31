import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, rgb, degrees, StandardFonts } from 'pdf-lib';
import type { Annotation } from '../types';
import { stripPdfMetadata } from './privacySanitizer';
import { sanitizeWinAnsi } from './fileConverter';

// Set up PDF.js worker (local only)
if (typeof window !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs';
}

export interface PDFPageInfo {
  pageNumber: number;
  width: number;
  height: number;
  rotation: number;
  thumbnailUrl?: string;
}

/**
 * Loads a PDF file and returns document proxy along with page metrics
 */
export async function loadPDFDocument(fileOrBuffer: File | ArrayBuffer | Uint8Array) {
  let bytes: Uint8Array;
  if (fileOrBuffer instanceof File) {
    bytes = new Uint8Array(await fileOrBuffer.arrayBuffer());
  } else if (fileOrBuffer instanceof Uint8Array) {
    bytes = fileOrBuffer.slice();
  } else {
    bytes = new Uint8Array(fileOrBuffer.slice(0));
  }

  const loadingTask = pdfjsLib.getDocument({
    data: bytes,
    cMapUrl: './pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: './pdfjs/standard_fonts/',
    wasmUrl: './pdfjs/wasm/',
    iccUrl: './pdfjs/iccs/',
  });

  const pdf = await loadingTask.promise;
  return pdf;
}

/**
 * Renders a specific PDF page to a canvas
 */
export async function renderPageToCanvas(
  pdf: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale: number = 1.5,
  rotation: number = 0
): Promise<{ width: number; height: number; viewportWidth: number; viewportHeight: number }> {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale, rotation: (page.rotate + rotation) % 360 });

  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Contesto 2D non disponibile');

  canvas.width = viewport.width;
  canvas.height = viewport.height;

  // Clear background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  const renderContext = {
    canvasContext: ctx,
    viewport: viewport,
    canvas: canvas as any,
  };

  await page.render(renderContext).promise;

  return {
    width: viewport.width,
    height: viewport.height,
    viewportWidth: viewport.width / scale,
    viewportHeight: viewport.height / scale,
  };
}

/**
 * Generates thumbnail data URL for a given page
 */
export async function generatePageThumbnail(
  pdf: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  thumbWidth: number = 180
): Promise<string> {
  const page = await pdf.getPage(pageNumber);
  const unscaledViewport = page.getViewport({ scale: 1.0 });
  const scale = thumbWidth / unscaledViewport.width;
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  await page.render({
    canvasContext: ctx,
    viewport,
    canvas: canvas as any,
  }).promise;

  return canvas.toDataURL('image/jpeg', 0.8);
}

/**
 * Extracts all text from a PDF file
 */
export async function extractTextFromPDF(pdf: pdfjsLib.PDFDocumentProxy): Promise<{ page: number; text: string }[]> {
  const result: { page: number; text: string }[] = [];
  const numPages = pdf.numPages;

  for (let i = 1; i <= numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const pageText = content.items
      .map(item => ('str' in item ? item.str : ''))
      .join(' ');
    result.push({ page: i, text: pageText });
  }

  return result;
}

/**
 * Bakes annotations into a brand-new PDF using pdf-lib.
 * Pages containing 'redact' boxes are flattened into rasterized images with black redaction bars
 * burned into the pixels so covered text/images are permanently unrecoverable.
 */
export async function exportAnnotatedPDF(
  originalPdfBytes: ArrayBuffer,
  annotationsByPage: Record<number, Annotation[]>,
  stripMetadata: boolean = true
): Promise<Uint8Array> {
  const srcDoc = await PDFDocument.load(originalPdfBytes);
  const outDoc = await PDFDocument.create();
  const font = await outDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await outDoc.embedFont(StandardFonts.HelveticaBold);

  const pageCount = srcDoc.getPageCount();
  const hasAnyRedaction = Object.values(annotationsByPage).some((list) =>
    list?.some((a) => a.type === 'redact')
  );
  const pdfJsDoc = hasAnyRedaction ? await loadPDFDocument(originalPdfBytes) : null;

  const hexToRgb = (hex: string) => {
    const clean = hex.replace('#', '');
    const r = parseInt(clean.substring(0, 2), 16) / 255 || 0;
    const g = parseInt(clean.substring(2, 4), 16) / 255 || 0;
    const b = parseInt(clean.substring(4, 6), 16) / 255 || 0;
    return rgb(r, g, b);
  };

  for (let pageIdx = 0; pageIdx < pageCount; pageIdx++) {
    const pageNum = pageIdx + 1;
    const annotations = annotationsByPage[pageNum] || [];
    const redactBoxes = annotations.filter((a) => a.type === 'redact');
    const nonRedactAnnotations = annotations.filter((a) => a.type !== 'redact');

    let page;
    if (redactBoxes.length > 0 && pdfJsDoc) {
      // Irreversible hard redaction: rasterize page + burn black boxes into pixels
      const pdfJsPage = await pdfJsDoc.getPage(pageNum);
      const baseViewport = pdfJsPage.getViewport({ scale: 1.0 });
      const renderScale = 2.0;
      const viewport = pdfJsPage.getViewport({ scale: renderScale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('Contesto 2D non disponibile per oscuramento');

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await pdfJsPage.render({
        canvasContext: ctx,
        viewport,
        canvas: canvas as any,
      }).promise;

      // Burn redaction boxes directly onto pixel buffer
      ctx.fillStyle = '#000000';
      for (const red of redactBoxes) {
        if (red.type === 'redact') {
          ctx.fillRect(
            red.x * renderScale,
            red.y * renderScale,
            red.width * renderScale,
            red.height * renderScale
          );
        }
      }

      const pngDataUrl = canvas.toDataURL('image/png');
      const base64 = pngDataUrl.split(',')[1];
      const pngBytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const embeddedPng = await outDoc.embedPng(pngBytes);

      page = outDoc.addPage([baseViewport.width, baseViewport.height]);
      page.drawImage(embeddedPng, {
        x: 0,
        y: 0,
        width: baseViewport.width,
        height: baseViewport.height,
      });

      // Release temporary canvas memory
      canvas.width = 0;
      canvas.height = 0;
    } else {
      const [copied] = await outDoc.copyPages(srcDoc, [pageIdx]);
      page = outDoc.addPage(copied);
    }

    if (nonRedactAnnotations.length === 0) continue;

    const { height } = page.getSize();

    for (const ann of nonRedactAnnotations) {
      if (ann.type === 'text') {
        const textY = height - ann.y - (ann.fontSize || 14);
        page.drawText(sanitizeWinAnsi(ann.text), {
          x: ann.x,
          y: Math.max(0, textY),
          size: ann.fontSize || 14,
          font: ann.isBold ? boldFont : font,
          color: hexToRgb(ann.color),
          opacity: ann.opacity || 1.0,
        });
      } else if (ann.type === 'rectangle') {
        page.drawRectangle({
          x: ann.x,
          y: height - ann.y - ann.height,
          width: ann.width,
          height: ann.height,
          borderWidth: ann.strokeWidth,
          borderColor: hexToRgb(ann.color),
          color: ann.fillColor ? hexToRgb(ann.fillColor) : undefined,
          opacity: ann.opacity || 1.0,
        });
      } else if (ann.type === 'circle') {
        const radiusX = ann.width / 2;
        const radiusY = ann.height / 2;
        page.drawEllipse({
          x: ann.x + radiusX,
          y: height - ann.y - radiusY,
          xScale: radiusX,
          yScale: radiusY,
          borderWidth: ann.strokeWidth,
          borderColor: hexToRgb(ann.color),
          color: ann.fillColor ? hexToRgb(ann.fillColor) : undefined,
          opacity: ann.opacity || 1.0,
        });
      } else if (ann.type === 'highlight' || ann.type === 'pen') {
        const points = ann.points;
        if (points && points.length > 1) {
          for (let i = 0; i < points.length - 1; i++) {
            const p1 = points[i];
            const p2 = points[i + 1];
            page.drawLine({
              start: { x: p1.x, y: height - p1.y },
              end: { x: p2.x, y: height - p2.y },
              thickness: ann.strokeWidth,
              color: hexToRgb(ann.color),
              opacity: ann.type === 'highlight' ? (ann.opacity || 0.45) : (ann.opacity || 1.0),
            });
          }
        }
      } else if (ann.type === 'stamp' || ann.type === 'signature') {
        if (ann.dataUrl) {
          const base64 = ann.dataUrl.split(',')[1];
          const imgBytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
          const embedded = await outDoc.embedPng(imgBytes);
          page.drawImage(embedded, {
            x: ann.x,
            y: height - ann.y - ann.height,
            width: ann.width,
            height: ann.height,
            opacity: ann.opacity || 1.0,
          });
        } else if (ann.text) {
          const stampBoxH = ann.height || 36;
          const stampBoxW = ann.width || 140;
          page.drawRectangle({
            x: ann.x,
            y: height - ann.y - stampBoxH,
            width: stampBoxW,
            height: stampBoxH,
            borderWidth: 2,
            borderColor: hexToRgb(ann.color),
            color: rgb(1, 0.95, 0.95),
            opacity: 0.9,
          });
          page.drawText(sanitizeWinAnsi(ann.text), {
            x: ann.x + 8,
            y: height - ann.y - stampBoxH + 10,
            size: 14,
            font: boldFont,
            color: hexToRgb(ann.color),
          });
        }
      }
    }
  }

  if (stripMetadata) {
    stripPdfMetadata(outDoc);
  }

  return await outDoc.save();
}

/**
 * Splits a PDF into multiple documents or extracts ranges
 */
export async function splitPDF(
  pdfBuffer: ArrayBuffer,
  ranges: { name: string; pageNumbers: number[] }[]
): Promise<{ fileName: string; data: Uint8Array }[]> {
  const originalPdf = await PDFDocument.load(pdfBuffer);
  const results: { fileName: string; data: Uint8Array }[] = [];

  for (const range of ranges) {
    const newDoc = await PDFDocument.create();
    // 0-indexed indices
    const indices = range.pageNumbers
      .map(p => p - 1)
      .filter(idx => idx >= 0 && idx < originalPdf.getPageCount());

    if (indices.length > 0) {
      const copiedPages = await newDoc.copyPages(originalPdf, indices);
      for (const page of copiedPages) {
        newDoc.addPage(page);
      }
      stripPdfMetadata(newDoc);
      const data = await newDoc.save();
      results.push({ fileName: range.name, data });
    }
  }

  return results;
}

/**
 * Compresses a PDF by downsampling pages to optimized JPEG images
 */
export async function compressPDF(
  pdfBuffer: ArrayBuffer,
  compressionLevel: 'extreme' | 'recommended' | 'low',
  onProgress?: (p: number) => void
): Promise<Uint8Array> {
  const pdf = await loadPDFDocument(pdfBuffer);
  const newDoc = await PDFDocument.create();
  const numPages = pdf.numPages;

  // Scale and JPEG quality depending on compression level
  const qualityMap = {
    extreme: { scale: 0.9, jpegQuality: 0.55 },
    recommended: { scale: 1.25, jpegQuality: 0.75 },
    low: { scale: 1.6, jpegQuality: 0.88 },
  };
  const { scale, jpegQuality } = qualityMap[compressionLevel];

  for (let i = 1; i <= numPages; i++) {
    onProgress?.(Math.round(((i - 1) / numPages) * 100));
    const page = await pdf.getPage(i);
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, viewport.width, viewport.height);

      await page.render({ canvasContext: ctx, viewport, canvas: canvas as any }).promise;

      const dataUrl = canvas.toDataURL('image/jpeg', jpegQuality);
      const base64 = dataUrl.split(',')[1];
      const imgBytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const embedded = await newDoc.embedJpg(imgBytes);

      // Preserve original aspect ratio in points
      const origViewport = page.getViewport({ scale: 1.0 });
      const newPage = newDoc.addPage([origViewport.width, origViewport.height]);
      newPage.drawImage(embedded, {
        x: 0,
        y: 0,
        width: origViewport.width,
        height: origViewport.height,
      });
    }
  }

  stripPdfMetadata(newDoc);
  onProgress?.(100);
  return await newDoc.save();
}

/**
 * Reorders, rotates, and deletes pages in a PDF
 */
export async function reorganizePDF(
  pdfBuffer: ArrayBuffer,
  pageOperations: { originalIndex: number; rotation: number }[]
): Promise<Uint8Array> {
  const srcDoc = await PDFDocument.load(pdfBuffer);
  const newDoc = await PDFDocument.create();

  const originalIndices = pageOperations.map(op => op.originalIndex);
  const copiedPages = await newDoc.copyPages(srcDoc, originalIndices);

  for (let i = 0; i < copiedPages.length; i++) {
    const page = copiedPages[i];
    const op = pageOperations[i];
    if (op.rotation !== 0) {
      page.setRotation(degrees((page.getRotation().angle + op.rotation) % 360));
    }
    newDoc.addPage(page);
  }

  stripPdfMetadata(newDoc);
  return await newDoc.save();
}

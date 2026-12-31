import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { createWorker, OEM } from 'tesseract.js';
import { loadPDFDocument } from './pdfModifier';
import { sanitizeSvgOffline, stripPdfMetadata } from './privacySanitizer';
import { sanitizeWinAnsi } from './fileConverter';

export interface Point2D {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export type ScanFilterType = 'original' | 'magic' | 'bw' | 'grayscale';
export type OcrLangType = 'ita' | 'eng' | 'ita+eng';

export const FULL_FRAME_CORNERS: [Point2D, Point2D, Point2D, Point2D] = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

export interface CornerDetectionResult {
  corners: [Point2D, Point2D, Point2D, Point2D];
  confident: boolean;
  edgeSupport: number;
  isFullFrame: boolean;
  reason?: string;
}

export interface OcrWordBox {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  confidence: number;
}

export interface ScannedPage {
  id: string;
  sourceFileName: string;
  sourcePageNumber: number; // 1-based
  sourceType: 'image' | 'pdf';
  originalBlob: Blob;
  originalUrl: string;
  processedBlob: Blob;
  processedUrl: string;
  thumbUrl: string;
  processedWidth: number;
  processedHeight: number;
  corners: [Point2D, Point2D, Point2D, Point2D]; // TL, TR, BR, BL
  detectedCorners: [Point2D, Point2D, Point2D, Point2D];
  uncertainBorders: boolean;
  uncertainReason?: string;
  isCropped: boolean;
  filter: ScanFilterType;
  rotation: number; // 0, 90, 180, 270
  brightness: number; // -50 to 50
  contrast: number; // -50 to 50
  hasDigitalText: boolean;
  digitalTextSnippet?: string;
  preserveOriginalPdfPage: boolean;
  sourcePdfBufferId?: string;
  ocrText?: string;
  ocrWords?: OcrWordBox[];
  ocrLang?: OcrLangType;
}

// Shared store for source PDF ArrayBuffers so a 100+ page PDF only keeps one buffer in memory
const pdfBufferStore = new Map<string, ArrayBuffer>();

export function registerSourcePdfBuffer(buffer: ArrayBuffer | Uint8Array): string {
  const id = `pdfbuf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const cleanBuf =
    buffer instanceof Uint8Array
      ? (buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer)
      : buffer;
  pdfBufferStore.set(id, cleanBuf);
  return id;
}

export function getSourcePdfBuffer(id?: string): ArrayBuffer | undefined {
  return id ? pdfBufferStore.get(id) : undefined;
}

export function clearUnusedPdfBuffers(activePages: ScannedPage[]): void {
  const usedIds = new Set(
    activePages.map((p) => p.sourcePdfBufferId).filter((id): id is string => Boolean(id))
  );
  for (const key of pdfBufferStore.keys()) {
    if (!usedIds.has(key)) {
      pdfBufferStore.delete(key);
    }
  }
}

export function revokeScannedPageUrls(page: ScannedPage): void {
  try {
    if (page.originalUrl) URL.revokeObjectURL(page.originalUrl);
    if (page.processedUrl && page.processedUrl !== page.originalUrl) {
      URL.revokeObjectURL(page.processedUrl);
    }
    if (
      page.thumbUrl &&
      page.thumbUrl !== page.processedUrl &&
      page.thumbUrl !== page.originalUrl
    ) {
      URL.revokeObjectURL(page.thumbUrl);
    }
  } catch {
    // ignore URL revocation errors in non-browser test environments
  }
}

function createAbortError(): Error {
  const err = new Error('Operazione annullata dall’utente.');
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function cloneCorners(
  c: [Point2D, Point2D, Point2D, Point2D]
): [Point2D, Point2D, Point2D, Point2D] {
  return [
    { x: c[0].x, y: c[0].y },
    { x: c[1].x, y: c[1].y },
    { x: c[2].x, y: c[2].y },
    { x: c[3].x, y: c[3].y },
  ];
}

export function isFullFrameCorners(
  c: [Point2D, Point2D, Point2D, Point2D],
  eps = 0.008
): boolean {
  return (
    Math.abs(c[0].x) <= eps &&
    Math.abs(c[0].y) <= eps &&
    Math.abs(c[1].x - 1) <= eps &&
    Math.abs(c[1].y) <= eps &&
    Math.abs(c[2].x - 1) <= eps &&
    Math.abs(c[2].y - 1) <= eps &&
    Math.abs(c[3].x) <= eps &&
    Math.abs(c[3].y - 1) <= eps
  );
}

/**
 * Loads an image URL/ObjectURL/dataURL into an HTMLImageElement
 */
export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(e);
    img.src = src;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType = 'image/jpeg',
  quality = 0.9
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Impossibile serializzare il canvas in Blob'));
        },
        mimeType,
        quality
      );
    } else {
      const dataUrl = canvas.toDataURL(mimeType, quality);
      const base64 = dataUrl.split(',')[1] || '';
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      resolve(new Blob([bytes], { type: mimeType }));
    }
  });
}

/**
 * Pure pixel-level document corner detector with geometric & edge-support certainty validation.
 * If borders are uncertain, returns FULL_FRAME_CORNERS (no cropping) and confident = false.
 */
export function detectDocumentCornersFromPixels(
  data: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number
): CornerDetectionResult {
  if (w < 24 || h < 24) {
    return {
      corners: cloneCorners(FULL_FRAME_CORNERS),
      confident: false,
      edgeSupport: 0,
      isFullFrame: true,
      reason: 'Immagine troppo piccola per rilevare i bordi',
    };
  }

  // 1. Grayscale luminance
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const idx = i * 4;
    gray[i] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
  }

  // 2. 3x3 Gaussian smoothing to suppress paper texture noise
  const smooth = new Float32Array(w * h);
  smooth.set(gray);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      smooth[y * w + x] =
        (gray[(y - 1) * w + (x - 1)] +
          2 * gray[(y - 1) * w + x] +
          gray[(y - 1) * w + (x + 1)] +
          2 * gray[y * w + (x - 1)] +
          4 * gray[y * w + x] +
          2 * gray[y * w + (x + 1)] +
          gray[(y + 1) * w + (x - 1)] +
          2 * gray[(y + 1) * w + x] +
          gray[(y + 1) * w + (x + 1)]) /
        16;
    }
  }

  // 3. Sobel gradient magnitude
  const grad = new Float32Array(w * h);
  let maxGrad = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const gx =
        -smooth[(y - 1) * w + (x - 1)] +
        smooth[(y - 1) * w + (x + 1)] -
        2 * smooth[y * w + (x - 1)] +
        2 * smooth[y * w + (x + 1)] -
        smooth[(y + 1) * w + (x - 1)] +
        smooth[(y + 1) * w + (x + 1)];
      const gy =
        -smooth[(y - 1) * w + (x - 1)] -
        2 * smooth[(y - 1) * w + x] -
        smooth[(y - 1) * w + (x + 1)] +
        smooth[(y + 1) * w + (x - 1)] +
        2 * smooth[(y + 1) * w + x] +
        smooth[(y + 1) * w + (x + 1)];
      const mag = Math.hypot(gx, gy);
      grad[y * w + x] = mag;
      if (mag > maxGrad) maxGrad = mag;
    }
  }

  if (maxGrad < 40) {
    return {
      corners: cloneCorners(FULL_FRAME_CORNERS),
      confident: false,
      edgeSupport: 0,
      isFullFrame: true,
      reason: 'Contrasto tra documento e sfondo insufficiente',
    };
  }

  // 4. Find extreme strong-edge candidates closest to the 4 normalized corners
  const thresh = maxGrad * 0.28;
  let bestTL = { x: -1, y: -1, score: Infinity };
  let bestTR = { x: -1, y: -1, score: Infinity };
  let bestBR = { x: -1, y: -1, score: Infinity };
  let bestBL = { x: -1, y: -1, score: Infinity };

  const pad = 2;
  for (let y = pad; y < h - pad; y++) {
    const ny = y / (h - 1);
    for (let x = pad; x < w - pad; x++) {
      if (grad[y * w + x] < thresh) continue;
      const nx = x / (w - 1);

      const dTL = nx * nx + ny * ny;
      const dTR = (1 - nx) * (1 - nx) + ny * ny;
      const dBR = (1 - nx) * (1 - nx) + (1 - ny) * (1 - ny);
      const dBL = nx * nx + (1 - ny) * (1 - ny);

      if (dTL < bestTL.score) bestTL = { x, y, score: dTL };
      if (dTR < bestTR.score) bestTR = { x, y, score: dTR };
      if (dBR < bestBR.score) bestBR = { x, y, score: dBR };
      if (dBL < bestBL.score) bestBL = { x, y, score: dBL };
    }
  }

  if (bestTL.x < 0 || bestTR.x < 0 || bestBR.x < 0 || bestBL.x < 0) {
    return {
      corners: cloneCorners(FULL_FRAME_CORNERS),
      confident: false,
      edgeSupport: 0,
      isFullFrame: true,
      reason: 'Nessun contorno quadrilatero rilevato',
    };
  }

  const quad: [Point2D, Point2D, Point2D, Point2D] = [
    { x: bestTL.x / (w - 1), y: bestTL.y / (h - 1) },
    { x: bestTR.x / (w - 1), y: bestTR.y / (h - 1) },
    { x: bestBR.x / (w - 1), y: bestBR.y / (h - 1) },
    { x: bestBL.x / (w - 1), y: bestBL.y / (h - 1) },
  ];

  // Check if corners essentially match the outer frame (already cropped/flat page)
  const nearOuterFrame =
    quad[0].x <= 0.035 &&
    quad[0].y <= 0.035 &&
    quad[1].x >= 0.965 &&
    quad[1].y <= 0.035 &&
    quad[2].x >= 0.965 &&
    quad[2].y >= 0.965 &&
    quad[3].x <= 0.035 &&
    quad[3].y >= 0.965;

  // 5. Geometric validation: convexity, area, side lengths, interior angles
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const c = quad[(i + 2) % 4];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const bcx = c.x - b.x;
    const bcy = c.y - b.y;
    const cross = abx * bcy - aby * bcx;
    if (cross <= 0.01) {
      return {
        corners: cloneCorners(FULL_FRAME_CORNERS),
        confident: false,
        edgeSupport: 0,
        isFullFrame: true,
        reason: 'Contorno rilevato non convesso',
      };
    }

    const len1 = Math.hypot(abx, aby);
    const len2 = Math.hypot(bcx, bcy);
    if (len1 < 0.3 || len2 < 0.3) {
      return {
        corners: cloneCorners(FULL_FRAME_CORNERS),
        confident: false,
        edgeSupport: 0,
        isFullFrame: true,
        reason: 'Area documento rilevata troppo ridotta',
      };
    }

    // Interior angle check: between ~55 deg and ~125 deg
    const ux = -abx / len1;
    const uy = -aby / len1;
    const vx = bcx / len2;
    const vy = bcy / len2;
    const cosAngle = ux * vx + uy * vy;
    if (Math.abs(cosAngle) > 0.58) {
      return {
        corners: cloneCorners(FULL_FRAME_CORNERS),
        confident: false,
        edgeSupport: 0,
        isFullFrame: true,
        reason: 'Angoli prospettici fuori tolleranza',
      };
    }
  }

  // Shoelace area in normalized [0..1]^2
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const p1 = quad[i];
    const p2 = quad[(i + 1) % 4];
    area2 += p1.x * p2.y - p2.x * p1.y;
  }
  const area = Math.abs(area2) * 0.5;
  if (area < 0.2) {
    return {
      corners: cloneCorners(FULL_FRAME_CORNERS),
      confident: false,
      edgeSupport: 0,
      isFullFrame: true,
      reason: 'Superficie rilevata inferiore al 20% della pagina',
    };
  }

  // 6. Measure actual gradient edge support along all 4 sides of the quad
  const supportThresh = maxGrad * 0.18;
  const sideSupports: number[] = [];
  const samples = 36;

  for (let i = 0; i < 4; i++) {
    const p1 = quad[i];
    const p2 = quad[(i + 1) % 4];
    let hits = 0;
    for (let s = 1; s <= samples; s++) {
      const t = s / (samples + 1);
      const px = Math.round((p1.x + (p2.x - p1.x) * t) * (w - 1));
      const py = Math.round((p1.y + (p2.y - p1.y) * t) * (h - 1));

      let localMax = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = py + dy;
        if (yy < 1 || yy >= h - 1) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = px + dx;
          if (xx < 1 || xx >= w - 1) continue;
          const g = grad[yy * w + xx];
          if (g > localMax) localMax = g;
        }
      }
      if (localMax >= supportThresh) hits++;
    }
    sideSupports.push(hits / samples);
  }

  const avgSupport = sideSupports.reduce((a, b) => a + b, 0) / 4;
  const minSideSupport = Math.min(...sideSupports);

  if (nearOuterFrame) {
    if (avgSupport >= 0.5) {
      return {
        corners: cloneCorners(FULL_FRAME_CORNERS),
        confident: true,
        edgeSupport: avgSupport,
        isFullFrame: true,
      };
    }
    return {
      corners: cloneCorners(FULL_FRAME_CORNERS),
      confident: false,
      edgeSupport: avgSupport,
      isFullFrame: true,
      reason: 'Bordi incerti vicino ai margini: nessun ritaglio applicato',
    };
  }

  if (avgSupport < 0.52 || minSideSupport < 0.3) {
    return {
      corners: cloneCorners(FULL_FRAME_CORNERS),
      confident: false,
      edgeSupport: avgSupport,
      isFullFrame: true,
      reason: 'Bordi del documento incerti o parziali: ritaglio disattivato',
    };
  }

  return {
    corners: quad,
    confident: true,
    edgeSupport: avgSupport,
    isFullFrame: false,
  };
}

/**
 * Downscales an image URL onto an offscreen canvas and runs corner + certainty detection.
 */
export async function detectDocumentCorners(imageUrl: string): Promise<CornerDetectionResult> {
  try {
    const img = await loadImage(imageUrl);
    const size = 220;
    const scale = Math.min(size / img.width, size / img.height, 1);
    const w = Math.max(32, Math.round(img.width * scale));
    const h = Math.max(32, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return {
        corners: cloneCorners(FULL_FRAME_CORNERS),
        confident: false,
        edgeSupport: 0,
        isFullFrame: true,
        reason: 'Canvas 2D non disponibile',
      };
    }

    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    const res = detectDocumentCornersFromPixels(data, w, h);
    canvas.width = 0;
    canvas.height = 0;
    return res;
  } catch {
    return {
      corners: cloneCorners(FULL_FRAME_CORNERS),
      confident: false,
      edgeSupport: 0,
      isFullFrame: true,
      reason: 'Impossibile analizzare i bordi dell’immagine',
    };
  }
}

function solveLinear8(A: number[][], b: number[]): number[] {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[maxRow][col])) {
        maxRow = r;
      }
    }
    [M[col], M[maxRow]] = [M[maxRow], M[col]];

    const pivot = M[col][col];
    if (Math.abs(pivot) < 1e-10) continue;

    for (let j = col; j <= n; j++) M[col][j] /= pivot;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) {
        M[r][j] -= factor * M[col][j];
      }
    }
  }

  return M.map((row) => row[n]);
}

export function computeHomography(
  dst: [number, number][],
  src: [number, number][]
): number[] {
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const [dx, dy] = dst[i];
    const [sx, sy] = src[i];
    A.push([dx, dy, 1, 0, 0, 0, -sx * dx, -sx * dy]);
    b.push(sx);
    A.push([0, 0, 0, dx, dy, 1, -sy * dx, -sy * dy]);
    b.push(sy);
  }

  const h = solveLinear8(A, b);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/**
 * Pure pixel-level bilinear perspective rectification + filter pipeline (testable in Node & Browser).
 */
export function warpAndFilterPixels(
  srcPixels: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  corners: [Point2D, Point2D, Point2D, Point2D],
  filter: ScanFilterType,
  brightness = 0,
  contrast = 0,
  maxDimension = 1800
): { pixels: Uint8ClampedArray; width: number; height: number } {
  const pTL: [number, number] = [corners[0].x * (srcW - 1), corners[0].y * (srcH - 1)];
  const pTR: [number, number] = [corners[1].x * (srcW - 1), corners[1].y * (srcH - 1)];
  const pBR: [number, number] = [corners[2].x * (srcW - 1), corners[2].y * (srcH - 1)];
  const pBL: [number, number] = [corners[3].x * (srcW - 1), corners[3].y * (srcH - 1)];

  const dist = (a: [number, number], b: [number, number]) =>
    Math.hypot(a[0] - b[0], a[1] - b[1]);

  let outW = Math.max(16, Math.round(Math.max(dist(pTL, pTR), dist(pBL, pBR))));
  let outH = Math.max(16, Math.round(Math.max(dist(pTL, pBL), dist(pTR, pBR))));

  if (outW > maxDimension || outH > maxDimension) {
    const scale = maxDimension / Math.max(outW, outH);
    outW = Math.max(16, Math.round(outW * scale));
    outH = Math.max(16, Math.round(outH * scale));
  }

  const dstCorners: [number, number][] = [
    [0, 0],
    [outW - 1, 0],
    [outW - 1, outH - 1],
    [0, outH - 1],
  ];
  const H = computeHomography(dstCorners, [pTL, pTR, pBR, pBL]);
  const dstPixels = new Uint8ClampedArray(outW * outH * 4);

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const denom = H[6] * x + H[7] * y + H[8];
      const sx = (H[0] * x + H[1] * y + H[2]) / denom;
      const sy = (H[3] * x + H[4] * y + H[5]) / denom;

      const dstIdx = (y * outW + x) * 4;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);

      if (x0 >= 0 && x0 < srcW - 1 && y0 >= 0 && y0 < srcH - 1) {
        const dx = sx - x0;
        const dy = sy - y0;
        const w00 = (1 - dx) * (1 - dy);
        const w10 = dx * (1 - dy);
        const w01 = (1 - dx) * dy;
        const w11 = dx * dy;

        const i00 = (y0 * srcW + x0) * 4;
        const i10 = i00 + 4;
        const i01 = i00 + srcW * 4;
        const i11 = i01 + 4;

        dstPixels[dstIdx] =
          srcPixels[i00] * w00 + srcPixels[i10] * w10 + srcPixels[i01] * w01 + srcPixels[i11] * w11;
        dstPixels[dstIdx + 1] =
          srcPixels[i00 + 1] * w00 + srcPixels[i10 + 1] * w10 + srcPixels[i01 + 1] * w01 + srcPixels[i11 + 1] * w11;
        dstPixels[dstIdx + 2] =
          srcPixels[i00 + 2] * w00 + srcPixels[i10 + 2] * w10 + srcPixels[i01 + 2] * w01 + srcPixels[i11 + 2] * w11;
        dstPixels[dstIdx + 3] = 255;
      } else {
        const cx = Math.min(srcW - 1, Math.max(0, Math.round(sx)));
        const cy = Math.min(srcH - 1, Math.max(0, Math.round(sy)));
        const i = (cy * srcW + cx) * 4;
        dstPixels[dstIdx] = srcPixels[i];
        dstPixels[dstIdx + 1] = srcPixels[i + 1];
        dstPixels[dstIdx + 2] = srcPixels[i + 2];
        dstPixels[dstIdx + 3] = 255;
      }
    }
  }

  applyFilterToImageData(dstPixels, outW, outH, filter, brightness, contrast);
  return { pixels: dstPixels, width: outW, height: outH };
}

/**
 * Pixel-level document enhancement filters (Original, Magic Color, Adaptive B&W, Grayscale)
 */
export function applyFilterToImageData(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  filter: ScanFilterType,
  brightness: number,
  contrast: number
): void {
  const len = w * h;
  const bOffset = brightness * 2.55;
  const cFactor = (259 * (contrast * 2.55 + 255)) / (255 * (259 - contrast * 2.55));

  if (filter === 'bw') {
    const gray = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      const idx = i * 4;
      let lum = 0.299 * pixels[idx] + 0.587 * pixels[idx + 1] + 0.114 * pixels[idx + 2];
      lum = cFactor * (lum - 128) + 128 + bOffset;
      gray[i] = Math.max(0, Math.min(255, Math.round(lum)));
    }

    const integral = new Int32Array(len);
    for (let y = 0; y < h; y++) {
      let rowSum = 0;
      for (let x = 0; x < w; x++) {
        rowSum += gray[y * w + x];
        integral[y * w + x] = (y > 0 ? integral[(y - 1) * w + x] : 0) + rowSum;
      }
    }

    const s = Math.max(12, Math.round(Math.min(w, h) / 16));
    const t = 0.15;

    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - s);
      const y2 = Math.min(h - 1, y + s);
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - s);
        const x2 = Math.min(w - 1, x + s);
        const count = (x2 - x1 + 1) * (y2 - y1 + 1);

        const sum =
          integral[y2 * w + x2] -
          (y1 > 0 ? integral[(y1 - 1) * w + x2] : 0) -
          (x1 > 0 ? integral[y2 * w + (x1 - 1)] : 0) +
          (y1 > 0 && x1 > 0 ? integral[(y1 - 1) * w + (x1 - 1)] : 0);

        const val = gray[y * w + x] * count <= sum * (1 - t) ? 15 : 255;
        const idx = (y * w + x) * 4;
        pixels[idx] = val;
        pixels[idx + 1] = val;
        pixels[idx + 2] = val;
      }
    }
    return;
  }

  for (let i = 0; i < len; i++) {
    const idx = i * 4;
    let r = pixels[idx];
    let g = pixels[idx + 1];
    let b = pixels[idx + 2];

    if (filter === 'grayscale') {
      let lum = 0.299 * r + 0.587 * g + 0.114 * b;
      lum = lum > 175 ? Math.min(255, lum + (lum - 175) * 0.85) : lum * 0.92;
      lum = cFactor * (lum - 128) + 128 + bOffset;
      const clamped = Math.max(0, Math.min(255, Math.round(lum)));
      pixels[idx] = clamped;
      pixels[idx + 1] = clamped;
      pixels[idx + 2] = clamped;
    } else if (filter === 'magic') {
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const lum = (maxC + minC) / 2;

      if (lum > 165 && maxC - minC < 45) {
        const factor = Math.min(1, (lum - 165) / 60);
        r = r + (255 - r) * factor * 0.85;
        g = g + (255 - g) * factor * 0.85;
        b = b + (255 - b) * factor * 0.85;
      } else {
        r = 1.25 * (r - 115) + 115;
        g = 1.25 * (g - 115) + 115;
        b = 1.25 * (b - 115) + 115;
      }

      r = cFactor * (r - 128) + 128 + bOffset;
      g = cFactor * (g - 128) + 128 + bOffset;
      b = cFactor * (b - 128) + 128 + bOffset;

      pixels[idx] = Math.max(0, Math.min(255, Math.round(r)));
      pixels[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      pixels[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
    } else if (brightness !== 0 || contrast !== 0) {
      r = cFactor * (r - 128) + 128 + bOffset;
      g = cFactor * (g - 128) + 128 + bOffset;
      b = cFactor * (b - 128) + 128 + bOffset;
      pixels[idx] = Math.max(0, Math.min(255, Math.round(r)));
      pixels[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      pixels[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }
}

/**
 * Non-blocking perspective crop, rotation, filter, and thumbnail generator returning compact Blobs.
 */
export async function processScannedPageToBlob(
  imageUrl: string,
  corners: [Point2D, Point2D, Point2D, Point2D],
  filter: ScanFilterType,
  rotation = 0,
  brightness = 0,
  contrast = 0,
  maxDimension = 1900,
  signal?: AbortSignal
): Promise<{
  processedBlob: Blob;
  thumbBlob: Blob;
  width: number;
  height: number;
}> {
  checkAbort(signal);
  const img = await loadImage(imageUrl);
  checkAbort(signal);

  const srcW = img.naturalWidth || img.width || 800;
  const srcH = img.naturalHeight || img.height || 1100;

  let warpCanvas = document.createElement('canvas');

  if (isFullFrameCorners(corners)) {
    // Fast path: no perspective crop needed, preserve full frame
    let outW = srcW;
    let outH = srcH;
    if (outW > maxDimension || outH > maxDimension) {
      const scale = maxDimension / Math.max(outW, outH);
      outW = Math.max(32, Math.round(outW * scale));
      outH = Math.max(32, Math.round(outH * scale));
    }
    warpCanvas.width = outW;
    warpCanvas.height = outH;
    const ctx = warpCanvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D non disponibile');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(img, 0, 0, outW, outH);

    if (filter !== 'original' || brightness !== 0 || contrast !== 0) {
      await yieldToMain();
      checkAbort(signal);
      const imgData = ctx.getImageData(0, 0, outW, outH);
      applyFilterToImageData(imgData.data, outW, outH, filter, brightness, contrast);
      ctx.putImageData(imgData, 0, 0);
    }
  } else {
    // Perspective rectification path with chunked yields so 100+ pages never block the UI
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = srcW;
    srcCanvas.height = srcH;
    const srcCtx = srcCanvas.getContext('2d');
    if (!srcCtx) throw new Error('Canvas 2D non disponibile');
    srcCtx.fillStyle = '#FFFFFF';
    srcCtx.fillRect(0, 0, srcW, srcH);
    srcCtx.drawImage(img, 0, 0);
    const srcImgData = srcCtx.getImageData(0, 0, srcW, srcH);
    const srcPixels = srcImgData.data;
    srcCanvas.width = 0;
    srcCanvas.height = 0;

    const pTL: [number, number] = [corners[0].x * (srcW - 1), corners[0].y * (srcH - 1)];
    const pTR: [number, number] = [corners[1].x * (srcW - 1), corners[1].y * (srcH - 1)];
    const pBR: [number, number] = [corners[2].x * (srcW - 1), corners[2].y * (srcH - 1)];
    const pBL: [number, number] = [corners[3].x * (srcW - 1), corners[3].y * (srcH - 1)];

    const dist = (a: [number, number], b: [number, number]) =>
      Math.hypot(a[0] - b[0], a[1] - b[1]);

    let outW = Math.max(64, Math.round(Math.max(dist(pTL, pTR), dist(pBL, pBR))));
    let outH = Math.max(64, Math.round(Math.max(dist(pTL, pBL), dist(pTR, pBR))));

    if (outW > maxDimension || outH > maxDimension) {
      const scale = maxDimension / Math.max(outW, outH);
      outW = Math.max(64, Math.round(outW * scale));
      outH = Math.max(64, Math.round(outH * scale));
    }

    const dstCorners: [number, number][] = [
      [0, 0],
      [outW - 1, 0],
      [outW - 1, outH - 1],
      [0, outH - 1],
    ];
    const H = computeHomography(dstCorners, [pTL, pTR, pBR, pBL]);

    warpCanvas.width = outW;
    warpCanvas.height = outH;
    const warpCtx = warpCanvas.getContext('2d')!;
    const dstImgData = warpCtx.createImageData(outW, outH);
    const dstPixels = dstImgData.data;

    for (let y = 0; y < outH; y++) {
      if (y > 0 && y % 350 === 0) {
        checkAbort(signal);
        await yieldToMain();
      }
      for (let x = 0; x < outW; x++) {
        const denom = H[6] * x + H[7] * y + H[8];
        const sx = (H[0] * x + H[1] * y + H[2]) / denom;
        const sy = (H[3] * x + H[4] * y + H[5]) / denom;

        const dstIdx = (y * outW + x) * 4;
        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);

        if (x0 >= 0 && x0 < srcW - 1 && y0 >= 0 && y0 < srcH - 1) {
          const dx = sx - x0;
          const dy = sy - y0;
          const w00 = (1 - dx) * (1 - dy);
          const w10 = dx * (1 - dy);
          const w01 = (1 - dx) * dy;
          const w11 = dx * dy;

          const i00 = (y0 * srcW + x0) * 4;
          const i10 = i00 + 4;
          const i01 = i00 + srcW * 4;
          const i11 = i01 + 4;

          dstPixels[dstIdx] =
            srcPixels[i00] * w00 + srcPixels[i10] * w10 + srcPixels[i01] * w01 + srcPixels[i11] * w11;
          dstPixels[dstIdx + 1] =
            srcPixels[i00 + 1] * w00 + srcPixels[i10 + 1] * w10 + srcPixels[i01 + 1] * w01 + srcPixels[i11 + 1] * w11;
          dstPixels[dstIdx + 2] =
            srcPixels[i00 + 2] * w00 + srcPixels[i10 + 2] * w10 + srcPixels[i01 + 2] * w01 + srcPixels[i11 + 2] * w11;
          dstPixels[dstIdx + 3] = 255;
        } else {
          const cx = Math.min(srcW - 1, Math.max(0, Math.round(sx)));
          const cy = Math.min(srcH - 1, Math.max(0, Math.round(sy)));
          const i = (cy * srcW + cx) * 4;
          dstPixels[dstIdx] = srcPixels[i];
          dstPixels[dstIdx + 1] = srcPixels[i + 1];
          dstPixels[dstIdx + 2] = srcPixels[i + 2];
          dstPixels[dstIdx + 3] = 255;
        }
      }
    }

    checkAbort(signal);
    applyFilterToImageData(dstPixels, outW, outH, filter, brightness, contrast);
    warpCtx.putImageData(dstImgData, 0, 0);
  }

  // Apply rotation if needed
  let finalCanvas = warpCanvas;
  const normalizedRot = ((rotation % 360) + 360) % 360;
  if (normalizedRot !== 0) {
    const rotCanvas = document.createElement('canvas');
    if (normalizedRot === 90 || normalizedRot === 270) {
      rotCanvas.width = warpCanvas.height;
      rotCanvas.height = warpCanvas.width;
    } else {
      rotCanvas.width = warpCanvas.width;
      rotCanvas.height = warpCanvas.height;
    }
    const rotCtx = rotCanvas.getContext('2d')!;
    rotCtx.translate(rotCanvas.width / 2, rotCanvas.height / 2);
    rotCtx.rotate((normalizedRot * Math.PI) / 180);
    rotCtx.drawImage(warpCanvas, -warpCanvas.width / 2, -warpCanvas.height / 2);
    warpCanvas.width = 0;
    warpCanvas.height = 0;
    finalCanvas = rotCanvas;
  }

  const finalW = finalCanvas.width;
  const finalH = finalCanvas.height;
  const processedBlob = await canvasToBlob(finalCanvas, 'image/jpeg', 0.9);

  // Build compact thumbnail for grid rendering (smooth 100+ page UI)
  const thumbMax = 240;
  const tScale = Math.min(thumbMax / finalW, thumbMax / finalH, 1);
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = Math.max(24, Math.round(finalW * tScale));
  thumbCanvas.height = Math.max(24, Math.round(finalH * tScale));
  const tCtx = thumbCanvas.getContext('2d')!;
  tCtx.drawImage(finalCanvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
  const thumbBlob = await canvasToBlob(thumbCanvas, 'image/jpeg', 0.72);

  finalCanvas.width = 0;
  finalCanvas.height = 0;
  thumbCanvas.width = 0;
  thumbCanvas.height = 0;

  return {
    processedBlob,
    thumbBlob,
    width: finalW,
    height: finalH,
  };
}

export interface BatchScanOptions {
  defaultFilter: ScanFilterType;
  autoCrop: boolean;
  consentRasterizeDigitalPdf: boolean;
  maxDimension?: number;
}

export interface BatchScanResult {
  pages: ScannedPage[];
  digitalPagesDetected: number;
  uncertainPagesDetected: number;
}

/**
 * Automatically ingests and scans multiple PDFs and images together without blocking the UI.
 * Detects pages that already contain digital text and keeps them vector-original unless user explicitly consented.
 */
export async function scanBatchFiles(
  files: File[],
  options: BatchScanOptions,
  onProgress?: (processed: number, total: number, status: string) => void,
  signal?: AbortSignal
): Promise<BatchScanResult> {
  checkAbort(signal);
  const maxDim = options.maxDimension || 1900;

  // 1. Pre-open PDFs to compute accurate total page count across all files
  interface PreparedInput {
    file: File;
    isPdf: boolean;
    pdfBufferId?: string;
    pdfDoc?: Awaited<ReturnType<typeof loadPDFDocument>>;
    pageCount: number;
  }

  const prepared: PreparedInput[] = [];
  let totalPages = 0;

  for (const file of files) {
    checkAbort(signal);
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (ext === 'doc' || ext === 'ppt') {
      throw new Error(
        `Formato legacy .${ext.toUpperCase()} non supportato nello Scanner. Salva come .DOCX/.PPTX o usa PDF/Immagini.`
      );
    }

    const isPdf = ext === 'pdf' || file.type === 'application/pdf';
    if (isPdf) {
      const buf = await file.arrayBuffer();
      const pdfDoc = await loadPDFDocument(buf);
      const bufId = registerSourcePdfBuffer(buf);
      prepared.push({
        file,
        isPdf: true,
        pdfBufferId: bufId,
        pdfDoc,
        pageCount: pdfDoc.numPages,
      });
      totalPages += pdfDoc.numPages;
    } else {
      prepared.push({
        file,
        isPdf: false,
        pageCount: 1,
      });
      totalPages += 1;
    }
    await yieldToMain();
  }

  const outPages: ScannedPage[] = [];
  let digitalPagesDetected = 0;
  let uncertainPagesDetected = 0;
  let doneCount = 0;

  try {
    for (const item of prepared) {
      checkAbort(signal);

      if (!item.isPdf) {
        onProgress?.(doneCount, totalPages, `Scansione immagine: ${item.file.name}`);
        await yieldToMain();

        let sourceBlob: Blob = item.file;
        if (
          item.file.type === 'image/svg+xml' ||
          item.file.name.toLowerCase().endsWith('.svg')
        ) {
          const cleanSvg = sanitizeSvgOffline(await item.file.text());
          sourceBlob = new Blob([cleanSvg], { type: 'image/svg+xml' });
        }

        const originalUrl = URL.createObjectURL(sourceBlob);
        const detection = await detectDocumentCorners(originalUrl);
        checkAbort(signal);

        const shouldCrop = options.autoCrop && detection.confident && !detection.isFullFrame;
        const uncertain = options.autoCrop && !detection.confident;
        if (uncertain) uncertainPagesDetected++;

        const activeCorners = shouldCrop
          ? cloneCorners(detection.corners)
          : cloneCorners(FULL_FRAME_CORNERS);

        const proc = await processScannedPageToBlob(
          originalUrl,
          activeCorners,
          options.defaultFilter,
          0,
          0,
          0,
          maxDim,
          signal
        );

        const processedUrl = URL.createObjectURL(proc.processedBlob);
        const thumbUrl = URL.createObjectURL(proc.thumbBlob);

        outPages.push({
          id: `scan-${Date.now()}-${doneCount}-${Math.random().toString(36).slice(2, 7)}`,
          sourceFileName: item.file.name,
          sourcePageNumber: 1,
          sourceType: 'image',
          originalBlob: sourceBlob,
          originalUrl,
          processedBlob: proc.processedBlob,
          processedUrl,
          thumbUrl,
          processedWidth: proc.width,
          processedHeight: proc.height,
          corners: activeCorners,
          detectedCorners: cloneCorners(detection.corners),
          uncertainBorders: uncertain,
          uncertainReason: detection.reason,
          isCropped: shouldCrop,
          filter: options.defaultFilter,
          rotation: 0,
          brightness: 0,
          contrast: 0,
          hasDigitalText: false,
          preserveOriginalPdfPage: false,
        });

        doneCount++;
        onProgress?.(doneCount, totalPages, `Elaborata ${doneCount} di ${totalPages}`);
      } else if (item.pdfDoc && item.pdfBufferId) {
        for (let pNum = 1; pNum <= item.pageCount; pNum++) {
          checkAbort(signal);
          onProgress?.(
            doneCount,
            totalPages,
            `Analisi ${item.file.name} (pag. ${pNum}/${item.pageCount})...`
          );
          await yieldToMain();

          const pdfPage = await item.pdfDoc.getPage(pNum);
          const textContent = await pdfPage.getTextContent();
          const rawDigitalText = textContent.items
            .map((it) => ('str' in it ? it.str : ''))
            .join(' ')
            .trim();
          const hasDigitalText = rawDigitalText.replace(/\s+/g, '').length >= 3;

          if (hasDigitalText) {
            digitalPagesDetected++;
          }

          if (hasDigitalText && !options.consentRasterizeDigitalPdf) {
            // Preserve vector PDF page without turning it into an image! Render lightweight preview only.
            const unscaled = pdfPage.getViewport({ scale: 1.0 });
            const previewScale = Math.min(360 / Math.max(unscaled.width, unscaled.height), 1.5);
            const viewport = pdfPage.getViewport({ scale: previewScale });

            const canvas = document.createElement('canvas');
            canvas.width = Math.max(32, Math.round(viewport.width));
            canvas.height = Math.max(32, Math.round(viewport.height));
            const ctx = canvas.getContext('2d', { alpha: false });
            if (!ctx) throw new Error('Canvas 2D non disponibile');
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await pdfPage.render({ canvasContext: ctx, viewport, canvas: canvas as any }).promise;

            const previewBlob = await canvasToBlob(canvas, 'image/jpeg', 0.8);
            canvas.width = 0;
            canvas.height = 0;

            const previewUrl = URL.createObjectURL(previewBlob);

            outPages.push({
              id: `scan-${Date.now()}-${doneCount}-${Math.random().toString(36).slice(2, 7)}`,
              sourceFileName: item.file.name,
              sourcePageNumber: pNum,
              sourceType: 'pdf',
              originalBlob: previewBlob,
              originalUrl: previewUrl,
              processedBlob: previewBlob,
              processedUrl: previewUrl,
              thumbUrl: previewUrl,
              processedWidth: Math.round(unscaled.width),
              processedHeight: Math.round(unscaled.height),
              corners: cloneCorners(FULL_FRAME_CORNERS),
              detectedCorners: cloneCorners(FULL_FRAME_CORNERS),
              uncertainBorders: false,
              isCropped: false,
              filter: 'original',
              rotation: 0,
              brightness: 0,
              contrast: 0,
              hasDigitalText: true,
              digitalTextSnippet: rawDigitalText.slice(0, 140),
              preserveOriginalPdfPage: true,
              sourcePdfBufferId: item.pdfBufferId,
            });
          } else {
            // Render PDF page at high resolution and run automatic document scanner
            const unscaled = pdfPage.getViewport({ scale: 1.0 });
            const targetScale = Math.min(
              2.2,
              maxDim / Math.max(unscaled.width, unscaled.height)
            );
            const viewport = pdfPage.getViewport({ scale: Math.max(1.0, targetScale) });

            const canvas = document.createElement('canvas');
            canvas.width = Math.max(64, Math.round(viewport.width));
            canvas.height = Math.max(64, Math.round(viewport.height));
            const ctx = canvas.getContext('2d', { alpha: false });
            if (!ctx) throw new Error('Canvas 2D non disponibile');
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await pdfPage.render({ canvasContext: ctx, viewport, canvas: canvas as any }).promise;

            const origBlob = await canvasToBlob(canvas, 'image/jpeg', 0.92);
            canvas.width = 0;
            canvas.height = 0;

            const originalUrl = URL.createObjectURL(origBlob);
            const detection = await detectDocumentCorners(originalUrl);
            checkAbort(signal);

            const shouldCrop = options.autoCrop && detection.confident && !detection.isFullFrame;
            const uncertain = options.autoCrop && !detection.confident;
            if (uncertain) uncertainPagesDetected++;

            const activeCorners = shouldCrop
              ? cloneCorners(detection.corners)
              : cloneCorners(FULL_FRAME_CORNERS);

            const proc = await processScannedPageToBlob(
              originalUrl,
              activeCorners,
              options.defaultFilter,
              0,
              0,
              0,
              maxDim,
              signal
            );

            const processedUrl = URL.createObjectURL(proc.processedBlob);
            const thumbUrl = URL.createObjectURL(proc.thumbBlob);

            outPages.push({
              id: `scan-${Date.now()}-${doneCount}-${Math.random().toString(36).slice(2, 7)}`,
              sourceFileName: item.file.name,
              sourcePageNumber: pNum,
              sourceType: 'pdf',
              originalBlob: origBlob,
              originalUrl,
              processedBlob: proc.processedBlob,
              processedUrl,
              thumbUrl,
              processedWidth: proc.width,
              processedHeight: proc.height,
              corners: activeCorners,
              detectedCorners: cloneCorners(detection.corners),
              uncertainBorders: uncertain,
              uncertainReason: detection.reason,
              isCropped: shouldCrop,
              filter: options.defaultFilter,
              rotation: 0,
              brightness: 0,
              contrast: 0,
              hasDigitalText,
              digitalTextSnippet: hasDigitalText ? rawDigitalText.slice(0, 140) : undefined,
              preserveOriginalPdfPage: false,
              sourcePdfBufferId: item.pdfBufferId,
            });
          }

          // Clean up PDF.js page resources to keep memory flat across 100+ pages
          try {
            pdfPage.cleanup();
          } catch {
            // ignore
          }

          doneCount++;
          onProgress?.(doneCount, totalPages, `Elaborata ${doneCount} di ${totalPages}`);
        }
      }
    }

    return {
      pages: outPages,
      digitalPagesDetected,
      uncertainPagesDetected,
    };
  } catch (err) {
    // On cancel or error, revoke all created ObjectURLs so zero memory leaks remain
    for (const p of outPages) {
      revokeScannedPageUrls(p);
    }
    throw err;
  }
}

/**
 * Converts a preserved digital PDF page into a rasterized scanned page AFTER explicit user consent.
 */
export async function rasterizePreservedDigitalPage(
  page: ScannedPage,
  filter: ScanFilterType,
  autoCrop = true,
  maxDimension = 1900,
  signal?: AbortSignal
): Promise<ScannedPage> {
  checkAbort(signal);
  const buf = getSourcePdfBuffer(page.sourcePdfBufferId);
  if (!buf) {
    throw new Error('Buffer PDF sorgente non trovato in memoria.');
  }

  const pdfDoc = await loadPDFDocument(buf);
  const pdfPage = await pdfDoc.getPage(page.sourcePageNumber);
  const unscaled = pdfPage.getViewport({ scale: 1.0 });
  const targetScale = Math.min(2.2, maxDimension / Math.max(unscaled.width, unscaled.height));
  const viewport = pdfPage.getViewport({ scale: Math.max(1.0, targetScale) });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(64, Math.round(viewport.width));
  canvas.height = Math.max(64, Math.round(viewport.height));
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas 2D non disponibile');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await pdfPage.render({ canvasContext: ctx, viewport, canvas: canvas as any }).promise;

  const origBlob = await canvasToBlob(canvas, 'image/jpeg', 0.92);
  canvas.width = 0;
  canvas.height = 0;
  try {
    pdfPage.cleanup();
  } catch {
    // ignore
  }

  const originalUrl = URL.createObjectURL(origBlob);
  const detection = await detectDocumentCorners(originalUrl);
  checkAbort(signal);

  const shouldCrop = autoCrop && detection.confident && !detection.isFullFrame;
  const uncertain = autoCrop && !detection.confident;
  const activeCorners = shouldCrop
    ? cloneCorners(detection.corners)
    : cloneCorners(FULL_FRAME_CORNERS);

  const proc = await processScannedPageToBlob(
    originalUrl,
    activeCorners,
    filter,
    page.rotation,
    page.brightness,
    page.contrast,
    maxDimension,
    signal
  );

  revokeScannedPageUrls(page);

  return {
    ...page,
    originalBlob: origBlob,
    originalUrl,
    processedBlob: proc.processedBlob,
    processedUrl: URL.createObjectURL(proc.processedBlob),
    thumbUrl: URL.createObjectURL(proc.thumbBlob),
    processedWidth: proc.width,
    processedHeight: proc.height,
    corners: activeCorners,
    detectedCorners: cloneCorners(detection.corners),
    uncertainBorders: uncertain,
    uncertainReason: detection.reason,
    isCropped: shouldCrop,
    filter,
    preserveOriginalPdfPage: false,
  };
}

export interface LocalOcrPathOverrides {
  workerPath?: string;
  corePath?: string;
  langPath?: string;
}

/**
 * Runs 100% local offline OCR (Italian / English) using bundled Tesseract.js worker, WASM, and traineddata.
 * Never makes external network calls.
 */
export async function runLocalOcrOnImage(
  image: Blob | Uint8Array | Buffer | string,
  lang: OcrLangType = 'ita+eng',
  pathOverrides?: LocalOcrPathOverrides
): Promise<{ text: string; words: OcrWordBox[] }> {
  const isBrowser = typeof window !== 'undefined' && typeof window.document !== 'undefined';

  const workerOptions: Record<string, unknown> = {
    langPath: pathOverrides?.langPath || './tesseract/lang-data',
    cacheMethod: 'none',
    gzip: true,
  };

  if (isBrowser) {
    workerOptions.workerPath = pathOverrides?.workerPath || './tesseract/worker.min.js';
    workerOptions.corePath = pathOverrides?.corePath || './tesseract';
    workerOptions.workerBlobURL = false;
  } else {
    if (pathOverrides?.workerPath) workerOptions.workerPath = pathOverrides.workerPath;
    if (pathOverrides?.corePath) workerOptions.corePath = pathOverrides.corePath;
  }

  const worker = await createWorker(lang, OEM.LSTM_ONLY, workerOptions);
  try {
    const res = await worker.recognize(image as any, {}, { text: true, blocks: true });
    const words: OcrWordBox[] = [];
    for (const block of res.data.blocks || []) {
      for (const par of block.paragraphs || []) {
        for (const line of par.lines || []) {
          for (const w of line.words || []) {
            if (w.text && w.text.trim()) {
              words.push({
                text: w.text.trim(),
                x0: w.bbox.x0,
                y0: w.bbox.y0,
                x1: w.bbox.x1,
                y1: w.bbox.y1,
                confidence: w.confidence,
              });
            }
          }
        }
      }
    }
    return {
      text: (res.data.text || '').trim(),
      words,
    };
  } finally {
    await worker.terminate();
  }
}

/**
 * Batch local OCR across multiple ScannedPages with progress bar and instant cancellation.
 * Skips pages that already preserve native digital PDF text.
 */
export async function runLocalOcrOnPages(
  pages: ScannedPage[],
  lang: OcrLangType = 'ita+eng',
  onProgress?: (done: number, total: number, status: string) => void,
  signal?: AbortSignal,
  pathOverrides?: LocalOcrPathOverrides
): Promise<ScannedPage[]> {
  checkAbort(signal);
  const targets = pages.filter((p) => !p.preserveOriginalPdfPage);
  if (targets.length === 0) return pages;

  const isBrowser = typeof window !== 'undefined' && typeof window.document !== 'undefined';
  const workerOptions: Record<string, unknown> = {
    langPath: pathOverrides?.langPath || './tesseract/lang-data',
    cacheMethod: 'none',
    gzip: true,
  };
  if (isBrowser) {
    workerOptions.workerPath = pathOverrides?.workerPath || './tesseract/worker.min.js';
    workerOptions.corePath = pathOverrides?.corePath || './tesseract';
    workerOptions.workerBlobURL = false;
  } else {
    if (pathOverrides?.workerPath) workerOptions.workerPath = pathOverrides.workerPath;
    if (pathOverrides?.corePath) workerOptions.corePath = pathOverrides.corePath;
  }

  onProgress?.(0, targets.length, `Avvio motore OCR locale (${lang.toUpperCase()})...`);
  const worker = await createWorker(lang, OEM.LSTM_ONLY, workerOptions);

  const onAbort = () => {
    worker.terminate().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const updatedMap = new Map<string, { text: string; words: OcrWordBox[] }>();

    for (let i = 0; i < targets.length; i++) {
      checkAbort(signal);
      const target = targets[i];
      onProgress?.(
        i,
        targets.length,
        `OCR pagina ${i + 1} di ${targets.length} (${target.sourceFileName})...`
      );
      await yieldToMain();

      const res = await worker.recognize(target.processedBlob as any, {}, { text: true, blocks: true });
      checkAbort(signal);

      const words: OcrWordBox[] = [];
      for (const block of res.data.blocks || []) {
        for (const par of block.paragraphs || []) {
          for (const line of par.lines || []) {
            for (const w of line.words || []) {
              if (w.text && w.text.trim()) {
                words.push({
                  text: w.text.trim(),
                  x0: w.bbox.x0,
                  y0: w.bbox.y0,
                  x1: w.bbox.x1,
                  y1: w.bbox.y1,
                  confidence: w.confidence,
                });
              }
            }
          }
        }
      }

      updatedMap.set(target.id, {
        text: (res.data.text || '').trim(),
        words,
      });
      onProgress?.(i + 1, targets.length, `OCR completato: ${i + 1}/${targets.length}`);
    }

    return pages.map((p) => {
      const ocr = updatedMap.get(p.id);
      if (!ocr) return p;
      return {
        ...p,
        ocrText: ocr.text,
        ocrWords: ocr.words,
        ocrLang: lang,
      };
    });
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await worker.terminate().catch(() => {});
  }
}

/**
 * Exports scanned pages (plus any preserved vector digital PDF pages and optional searchable OCR text layer)
 * into a clean multi-page PDF.
 */
export async function scannedPagesToPdf(
  pages: ScannedPage[],
  pageFormat: 'a4' | 'fit' = 'a4',
  options?: {
    stripMetadata?: boolean;
    embedOcrText?: boolean;
    onProgress?: (done: number, total: number, status: string) => void;
    signal?: AbortSignal;
  }
): Promise<Uint8Array> {
  const signal = options?.signal;
  checkAbort(signal);

  const pdfDoc = await PDFDocument.create();
  const ocrFont = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const srcPdfCache = new Map<string, PDFDocument>();
  const embedOcr = options?.embedOcrText !== false;

  for (let idx = 0; idx < pages.length; idx++) {
    checkAbort(signal);
    if (idx > 0 && idx % 5 === 0) {
      await yieldToMain();
    }
    const pageItem = pages[idx];
    options?.onProgress?.(idx, pages.length, `Creazione PDF: pagina ${idx + 1} di ${pages.length}...`);

    // 1. Keep native digital PDF page as vector without turning it into an image!
    if (pageItem.preserveOriginalPdfPage && pageItem.sourcePdfBufferId) {
      const rawBuf = getSourcePdfBuffer(pageItem.sourcePdfBufferId);
      if (rawBuf) {
        let srcDoc = srcPdfCache.get(pageItem.sourcePdfBufferId);
        if (!srcDoc) {
          srcDoc = await PDFDocument.load(rawBuf, { ignoreEncryption: true });
          srcPdfCache.set(pageItem.sourcePdfBufferId, srcDoc);
        }
        const [copiedPage] = await pdfDoc.copyPages(srcDoc, [pageItem.sourcePageNumber - 1]);
        if (pageItem.rotation) {
          copiedPage.setRotation(
            degrees((copiedPage.getRotation().angle + pageItem.rotation) % 360)
          );
        }
        pdfDoc.addPage(copiedPage);
        continue;
      }
    }

    // 2. Embed processed scan image
    const bytes = new Uint8Array(await pageItem.processedBlob.arrayBuffer());
    const embeddedImg =
      pageItem.processedBlob.type === 'image/png'
        ? await pdfDoc.embedPng(bytes)
        : await pdfDoc.embedJpg(bytes);
    const { width: imgW, height: imgH } = embeddedImg.scale(1);

    let pageWidth = imgW;
    let pageHeight = imgH;
    let drawX = 0;
    let drawY = 0;
    let drawW = imgW;
    let drawH = imgH;

    if (pageFormat === 'a4') {
      const isLandscape = imgW > imgH;
      pageWidth = isLandscape ? 841.89 : 595.28;
      pageHeight = isLandscape ? 595.28 : 841.89;
      const margin = 14;
      const maxW = pageWidth - margin * 2;
      const maxH = pageHeight - margin * 2;
      const scale = Math.min(maxW / imgW, maxH / imgH);
      drawW = imgW * scale;
      drawH = imgH * scale;
      drawX = (pageWidth - drawW) / 2;
      drawY = (pageHeight - drawH) / 2;
    }

    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    page.drawImage(embeddedImg, {
      x: drawX,
      y: drawY,
      width: drawW,
      height: drawH,
    });

    // 3. Embed invisible searchable OCR text layer aligned to scanned image coordinates
    if (embedOcr && pageItem.ocrWords && pageItem.ocrWords.length > 0) {
      const refW = pageItem.processedWidth || imgW;
      const refH = pageItem.processedHeight || imgH;
      const scaleX = drawW / refW;
      const scaleY = drawH / refH;

      for (const word of pageItem.ocrWords) {
        const safeText = sanitizeWinAnsi(word.text).trim();
        if (!safeText) continue;

        const boxH = Math.max(4, (word.y1 - word.y0) * scaleY);
        const fontSize = Math.max(4, Math.min(72, boxH * 0.85));
        const pdfX = drawX + word.x0 * scaleX;
        const pdfY = drawY + drawH - word.y1 * scaleY;

        page.drawText(safeText, {
          x: Math.max(0, pdfX),
          y: Math.max(0, pdfY),
          size: fontSize,
          font: ocrFont,
          color: rgb(0, 0, 0),
          opacity: 0.002, // Invisible visually, selectable & searchable in PDF readers
        });
      }
    } else if (embedOcr && pageItem.ocrText && pageItem.ocrText.trim()) {
      const lines = pageItem.ocrText.split(/\r?\n/).filter((l) => l.trim().length > 0);
      let curY = drawY + drawH - 14;
      for (const line of lines) {
        const safeLine = sanitizeWinAnsi(line).trim();
        if (!safeLine) continue;
        page.drawText(safeLine, {
          x: drawX + 8,
          y: Math.max(4, curY),
          size: 9,
          font: ocrFont,
          color: rgb(0, 0, 0),
          opacity: 0.002,
        });
        curY -= 12;
        if (curY < 8) break;
      }
    }
  }

  if (options?.stripMetadata !== false) {
    stripPdfMetadata(pdfDoc);
  }

  options?.onProgress?.(pages.length, pages.length, 'Serializzazione finale PDF...');
  return pdfDoc.save();
}

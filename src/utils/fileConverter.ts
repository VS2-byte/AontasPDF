import { PDFDocument, rgb, degrees, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import type { ConversionOptions, ProcessFileItem } from '../types';
import { encryptPdfBytes, sanitizeHtmlOffline, sanitizeSvgOffline, stripPdfMetadata } from './privacySanitizer';

export interface MergeResult {
  pdfBytes: Uint8Array;
  processedCount: number;
  totalCount: number;
  errors: { fileName: string; error: string }[];
}

/**
 * Resolves page dimensions in PDF points based on pageSize and orientation
 */
function resolvePageDimensions(
  pageSize: ConversionOptions['pageSize'],
  isLandscape: boolean,
  originalW?: number,
  originalH?: number
): [number, number] {
  if ((pageSize === 'original' || pageSize === 'fit-content') && originalW && originalH) {
    return [originalW, originalH];
  }
  const baseW = pageSize === 'letter' ? 612 : 595.28;
  const baseH = pageSize === 'letter' ? 792 : 841.89;
  return isLandscape ? [baseH, baseW] : [baseW, baseH];
}

function resolveMargin(margins: ConversionOptions['margins'], defaultStd = 32): number {
  switch (margins) {
    case 'none':
      return 0;
    case 'small':
      return 16;
    case 'large':
      return 48;
    case 'standard':
    default:
      return defaultStd;
  }
}

function parseHexRgb(hex?: string) {
  const clean = (hex || '#E11D48').replace('#', '');
  if (clean.length !== 6) return rgb(0.88, 0.11, 0.28);
  const r = parseInt(clean.substring(0, 2), 16) / 255;
  const g = parseInt(clean.substring(2, 4), 16) / 255;
  const b = parseInt(clean.substring(4, 6), 16) / 255;
  if (isNaN(r) || isNaN(g) || isNaN(b)) return rgb(0.88, 0.11, 0.28);
  return rgb(r, g, b);
}

function toRoman(num: number): string {
  const map: [number, string][] = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
    [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
  ];
  let n = Math.max(1, Math.floor(num));
  let out = '';
  for (const [val, sym] of map) {
    while (n >= val) {
      out += sym;
      n -= val;
    }
  }
  return out;
}

/**
 * Robust WinAnsi string sanitizer for pdf-lib standard fonts.
 * Replaces non-WinAnsi unicode, smart quotes, mathematical symbols, emojis, and unmapped characters
 * with clean, safe equivalents to guarantee NO "WinAnsi cannot encode" crashes.
 */
export function sanitizeWinAnsi(input: string): string {
  if (!input) return '';

  return input
    // Smart quotes and dashes
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2013\u2014\u2015]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2022/g, '*')
    .replace(/\u25CF/g, '*')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u2194/g, '<->')
    .replace(/\u2713|\u2714/g, '[v]')
    .replace(/\u2717|\u2718/g, '[x]')
    .replace(/\u2260/g, '!=')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/\u00B1/g, '+/-')
    .replace(/\u00D7/g, 'x')
    .replace(/\u00F7/g, '/')
    .replace(/\u20AC/g, 'EUR')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '') // Non-printable control characters
    // Keep standard Latin-1 supplement (0x00A0 - 0x00FF: e.g. à, è, é, ì, ò, ù, ç, ñ, ä, ö, ü)
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, (char) => {
      // Try decomposing accents (e.g. accented letters outside Latin-1)
      const decomposed = char.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (decomposed && decomposed.charCodeAt(0) <= 255) {
        return decomposed;
      }
      return ' ';
    });
}

/**
 * Parses page range string like "1-3, 5, 7-9" into an array of 0-based page indices
 */
export function parsePageRange(rangeStr: string, totalPages: number): number[] {
  if (!rangeStr || rangeStr.trim().toLowerCase() === 'all') {
    return Array.from({ length: totalPages }, (_, i) => i);
  }

  const result = new Set<number>();
  const parts = rangeStr.split(',');

  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.includes('-')) {
      const [startStr, endStr] = trimmed.split('-');
      const start = Math.max(1, parseInt(startStr.trim(), 10));
      const end = Math.min(totalPages, parseInt(endStr.trim(), 10));
      if (!isNaN(start) && !isNaN(end)) {
        for (let i = start; i <= end; i++) {
          result.add(i - 1);
        }
      }
    } else {
      const pageNum = parseInt(trimmed, 10);
      if (!isNaN(pageNum) && pageNum >= 1 && pageNum <= totalPages) {
        result.add(pageNum - 1);
      }
    }
  }

  const sorted = Array.from(result).sort((a, b) => a - b);
  return sorted.length > 0 ? sorted : Array.from({ length: totalPages }, (_, i) => i);
}

/**
 * Identifies file category based on extension and MIME type
 */
export function detectFileCategory(file: File): ProcessFileItem['category'] {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const type = file.type.toLowerCase();

  if (ext === 'pdf' || type.includes('pdf')) return 'pdf';
  if (
    ['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif', 'bmp', 'tiff', 'tif', 'ico', 'avif', 'heic'].includes(ext) ||
    type.startsWith('image/')
  ) {
    return 'image';
  }
  if (
    ['xlsx', 'xls', 'csv', 'tsv', 'ods', 'xlsm', 'xlsb'].includes(ext) ||
    type.includes('spreadsheet') ||
    type.includes('excel') ||
    type.includes('csv')
  ) {
    return 'spreadsheet';
  }
  if (
    ['pptx', 'odp', 'ppsx', 'key'].includes(ext) ||
    (type.includes('presentation') && !['ppt', 'pps'].includes(ext))
  ) {
    return 'presentation';
  }
  if (
    ['docx', 'odt', 'rtf', 'gdoc', 'html', 'htm', 'md', 'markdown', 'txt'].includes(ext) ||
    (type.includes('wordprocessingml') || type.includes('document') || type.includes('html') || type.includes('rtf'))
  ) {
    return 'document';
  }
  if (
    [
      'js', 'ts', 'jsx', 'tsx', 'json', 'xml', 'css', 'py', 'java', 'c', 'cpp',
      'rs', 'go', 'sh', 'sql', 'yaml', 'yml', 'php', 'rb', 'kt', 'swift', 'ini', 'log'
    ].includes(ext)
  ) {
    return 'code';
  }
  return 'document';
}

/**
 * Helper to safely measure text width with fallback
 */
function safeMeasureText(font: PDFFont, text: string, fontSize: number): number {
  try {
    return font.widthOfTextAtSize(text, fontSize);
  } catch {
    return text.length * fontSize * 0.55;
  }
}

/**
 * Safely wraps a line of text into chunks fitting max width
 */
function wrapTextToWidth(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const sanitized = sanitizeWinAnsi(text).trim();
  if (!sanitized) return [''];

  const words = sanitized.split(/\s+/);
  const lines: string[] = [];
  let currentLine = '';

  for (const word of words) {
    const testLine = currentLine ? `${currentLine} ${word}` : word;
    const testWidth = safeMeasureText(font, testLine, fontSize);

    if (testWidth <= maxWidth) {
      currentLine = testLine;
    } else {
      if (currentLine) {
        lines.push(currentLine);
      }
      // If a single word is wider than maxWidth, break it down
      if (safeMeasureText(font, word, fontSize) > maxWidth) {
        let piece = '';
        for (const char of word) {
          if (safeMeasureText(font, piece + char, fontSize) <= maxWidth) {
            piece += char;
          } else {
            lines.push(piece);
            piece = char;
          }
        }
        currentLine = piece;
      } else {
        currentLine = word;
      }
    }
  }

  if (currentLine) {
    lines.push(currentLine);
  }

  return lines.length > 0 ? lines : [''];
}

/**
 * Reads an image file and renders to canvas with high resolution and clamped dimension limits
 */
async function imageToCanvas(file: File, options: ConversionOptions): Promise<HTMLCanvasElement> {
  let sourceBlob: Blob = file;
  if (file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg')) {
    const rawSvg = await file.text();
    const cleanSvg = sanitizeSvgOffline(rawSvg);
    sourceBlob = new Blob([cleanSvg], { type: 'image/svg+xml' });
  }

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(sourceBlob);
    const img = new Image();

    img.onload = () => {
      URL.revokeObjectURL(objectUrl);

      const MAX_CANVAS_DIM = 4096;
      let naturalW = img.naturalWidth || img.width || 800;
      let naturalH = img.naturalHeight || img.height || 600;

      if (naturalW <= 0 || naturalH <= 0) {
        naturalW = 1200;
        naturalH = 1600;
      }

      let scale = 1;
      if (naturalW > MAX_CANVAS_DIM || naturalH > MAX_CANVAS_DIM) {
        scale = Math.min(MAX_CANVAS_DIM / naturalW, MAX_CANVAS_DIM / naturalH);
      }

      const targetDPI = options.quality.dpi || 150;
      const dpiFactor = Math.min(2.5, Math.max(0.5, targetDPI / 96));
      let finalW = Math.round(naturalW * scale * (options.quality.optimizeImages ? Math.min(1, dpiFactor) : 1));
      let finalH = Math.round(naturalH * scale * (options.quality.optimizeImages ? Math.min(1, dpiFactor) : 1));

      finalW = Math.max(10, Math.min(MAX_CANVAS_DIM, finalW));
      finalH = Math.max(10, Math.min(MAX_CANVAS_DIM, finalH));

      const canvas = document.createElement('canvas');
      canvas.width = finalW;
      canvas.height = finalH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error("Impossibile allocare il contesto canvas 2D per l'immagine."));
        return;
      }

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, finalW, finalH);
      ctx.drawImage(img, 0, 0, finalW, finalH);

      if (options.quality.colorSpace === 'grayscale') {
        try {
          const imgData = ctx.getImageData(0, 0, finalW, finalH);
          const data = imgData.data;
          for (let i = 0; i < data.length; i += 4) {
            const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            data[i] = gray;
            data[i + 1] = gray;
            data[i + 2] = gray;
          }
          ctx.putImageData(imgData, 0, 0);
        } catch {
          // ignore
        }
      }

      resolve(canvas);
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Errore durante il caricamento dell'immagine '${file.name}'. Formato non valido o corrotto.`));
    };

    img.src = objectUrl;
  });
}

/**
 * Converts image to PDF document
 */
async function imageToPdf(file: File, options: ConversionOptions): Promise<PDFDocument> {
  const canvas = await imageToCanvas(file, options);
  const pdfDoc = await PDFDocument.create();

  const isPrintPng = options.quality.preset === 'print-300' && (file.type === 'image/png' || file.name.endsWith('.png'));
  const mimeType = isPrintPng ? 'image/png' : 'image/jpeg';
  const quality = Math.min(1.0, Math.max(0.2, options.quality.jpegQuality || 0.85));

  const dataUrl = canvas.toDataURL(mimeType, quality);
  const base64Data = dataUrl.split(',')[1];
  if (!base64Data) {
    throw new Error(`Impossibile serializzare i dati dell'immagine ${file.name}`);
  }

  const binaryString = atob(base64Data);
  const imageBytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    imageBytes[i] = binaryString.charCodeAt(i);
  }

  const embeddedImage = mimeType === 'image/png'
    ? await pdfDoc.embedPng(imageBytes)
    : await pdfDoc.embedJpg(imageBytes);

  const imgWidth = embeddedImage.width;
  const imgHeight = embeddedImage.height;

  const isLandscape =
    options.pageOrientation === 'landscape' ||
    (options.pageOrientation === 'auto' && imgWidth > imgHeight);
  const [targetPageWidth, targetPageHeight] = resolvePageDimensions(
    options.pageSize,
    isLandscape,
    imgWidth,
    imgHeight
  );

  const page = pdfDoc.addPage([targetPageWidth, targetPageHeight]);

  const marginVal = resolveMargin(options.margins, 28);
  const availWidth = Math.max(50, targetPageWidth - marginVal * 2);
  const availHeight = Math.max(50, targetPageHeight - marginVal * 2);

  const scale = Math.min(availWidth / imgWidth, availHeight / imgHeight);
  const finalWidth = imgWidth * scale;
  const finalHeight = imgHeight * scale;

  const posX = (targetPageWidth - finalWidth) / 2;
  const posY = (targetPageHeight - finalHeight) / 2;

  page.drawImage(embeddedImage, {
    x: posX,
    y: posY,
    width: finalWidth,
    height: finalHeight,
  });

  return pdfDoc;
}

/**
 * Converts Microsoft Excel (.xlsx, .xls), CSV, TSV, or OpenDocument (.ods) spreadsheets
 * into pristine, structured, digitized tabular A4 PDF pages.
 */
async function spreadsheetToPdf(file: File, options: ConversionOptions): Promise<PDFDocument> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const arrayBuffer = await file.arrayBuffer();
  const workbook = XLSX.read(arrayBuffer, { type: 'array' });

  const sheetNames = workbook.SheetNames || [];
  if (sheetNames.length === 0) {
    const page = pdfDoc.addPage([595.28, 841.89]);
    page.drawText(sanitizeWinAnsi(`File Excel vuoto: ${file.name}`), {
      x: 40,
      y: 800,
      size: 12,
      font: boldFont,
      color: rgb(0.2, 0.2, 0.2),
    });
    return pdfDoc;
  }

  for (let sIdx = 0; sIdx < sheetNames.length; sIdx++) {
    const sheetName = sheetNames[sIdx];
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    const rawRows: unknown[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });

    // Filter completely empty trailing rows
    const rows = rawRows.filter((r) => Array.isArray(r) && r.some((c) => String(c).trim().length > 0));

    // Determine max columns in sheet
    let maxCols = 0;
    for (const row of rows) {
      if (Array.isArray(row)) {
        maxCols = Math.max(maxCols, row.length);
      }
    }

    // Limit columns to max 16 to keep table readable on A4
    const colCount = Math.max(1, Math.min(16, maxCols));

    // Determine page orientation: if more than 5 columns, use Landscape A4 for optimal table display
    const isLandscape =
      options.pageOrientation === 'landscape' ||
      (options.pageOrientation === 'auto' && colCount > 5);

    const [pageWidth, pageHeight] = resolvePageDimensions(options.pageSize, isLandscape);

    const margin = Math.max(10, resolveMargin(options.margins, 32));
    const contentWidth = pageWidth - margin * 2;
    const contentHeight = pageHeight - margin * 2;

    if (rows.length === 0) {
      const page = pdfDoc.addPage([pageWidth, pageHeight]);
      page.drawText(sanitizeWinAnsi(`${file.name} - Foglio: "${sheetName}" (Foglio vuoto)`), {
        x: margin,
        y: pageHeight - margin - 20,
        size: 11,
        font: boldFont,
        color: rgb(0.4, 0.4, 0.4),
      });
      continue;
    }

    // Sample column contents to determine proportional widths
    const colMaxLens: number[] = new Array(colCount).fill(4);
    const sampleRows = rows.slice(0, 100);
    for (const row of sampleRows) {
      for (let c = 0; c < colCount; c++) {
        const valStr = String((row as any[])[c] ?? '');
        colMaxLens[c] = Math.max(colMaxLens[c], Math.min(35, valStr.length));
      }
    }

    const totalWeight = colMaxLens.reduce((a, b) => a + b, 0);
    const colWidths = colMaxLens.map((w) => {
      const propWidth = (w / totalWeight) * contentWidth;
      return Math.max(35, propWidth);
    });

    // Re-normalize colWidths so sum equals contentWidth exactly
    const currentSum = colWidths.reduce((a, b) => a + b, 0);
    const scaleFactor = contentWidth / currentSum;
    for (let c = 0; c < colCount; c++) {
      colWidths[c] = colWidths[c] * scaleFactor;
    }

    // Column X positions
    const colPositions: number[] = [];
    let curX = margin;
    for (let c = 0; c < colCount; c++) {
      colPositions.push(curX);
      curX += colWidths[c];
    }

    const rowHeight = 20;
    const headerHeight = 24;

    let currentPage: PDFPage | null = null;
    let currentY = 0;
    let pageSheetNum = 1;

    // Helper to start a new page and draw header
    const startNewTablePage = () => {
      currentPage = pdfDoc.addPage([pageWidth, pageHeight]);
      currentY = pageHeight - margin;

      // Sheet title header banner
      const titleText = sanitizeWinAnsi(
        `${file.name} | Foglio: "${sheetName}" ${pageSheetNum > 1 ? `(Pag. ${pageSheetNum})` : ''}`
      );
      currentPage.drawText(titleText, {
        x: margin,
        y: currentY - 10,
        size: 9.5,
        font: boldFont,
        color: rgb(0.12, 0.16, 0.24),
      });

      // Subtle top divider
      currentPage.drawRectangle({
        x: margin,
        y: currentY - 16,
        width: contentWidth,
        height: 1,
        color: rgb(0.85, 0.88, 0.92),
      });

      currentY -= 26;

      // Draw table header row background
      currentPage.drawRectangle({
        x: margin,
        y: currentY - headerHeight,
        width: contentWidth,
        height: headerHeight,
        color: rgb(0.12, 0.16, 0.24), // Executive dark navy
      });

      // Draw header cell labels (Row 0 or Column letters)
      const headerRow = rows[0] as any[];
      for (let c = 0; c < colCount; c++) {
        const rawHeader = headerRow && headerRow[c] !== undefined && String(headerRow[c]).trim().length > 0
          ? String(headerRow[c])
          : `Colonna ${c + 1}`;
        const cleanHeader = sanitizeWinAnsi(rawHeader);

        // Clip text to column width
        const cellW = colWidths[c];
        let headerText = cleanHeader;
        while (headerText.length > 1 && safeMeasureText(boldFont, headerText, 8) > cellW - 8) {
          headerText = headerText.slice(0, -1);
        }
        if (headerText !== cleanHeader && headerText.length > 2) {
          headerText = headerText.slice(0, -1) + '..';
        }

        currentPage.drawText(headerText, {
          x: colPositions[c] + 4,
          y: currentY - headerHeight + 7,
          size: 8,
          font: boldFont,
          color: rgb(1, 1, 1),
        });

        // Vertical column separator in header
        if (c > 0) {
          currentPage.drawLine({
            start: { x: colPositions[c], y: currentY },
            end: { x: colPositions[c], y: currentY - headerHeight },
            thickness: 0.6,
            color: rgb(0.25, 0.3, 0.4),
          });
        }
      }

      currentY -= headerHeight;
      pageSheetNum++;
    };

    startNewTablePage();

    // Draw data rows (start from row 1 if row 0 was used as header)
    const dataRows = rows.slice(1);

    for (let rIdx = 0; rIdx < dataRows.length; rIdx++) {
      if (!currentPage || currentY - rowHeight < margin + 15) {
        startNewTablePage();
      }

      const row = (dataRows[rIdx] as any[]) || [];
      const isEven = rIdx % 2 === 0;

      // Alternating row background
      currentPage!.drawRectangle({
        x: margin,
        y: currentY - rowHeight,
        width: contentWidth,
        height: rowHeight,
        color: isEven ? rgb(0.96, 0.98, 1.0) : rgb(1, 1, 1),
      });

      // Bottom cell border
      currentPage!.drawLine({
        start: { x: margin, y: currentY - rowHeight },
        end: { x: margin + contentWidth, y: currentY - rowHeight },
        thickness: 0.5,
        color: rgb(0.88, 0.9, 0.94),
      });

      // Draw each cell
      for (let c = 0; c < colCount; c++) {
        const val = row[c];
        const valStr = val !== undefined && val !== null ? String(val) : '';
        const cleanVal = sanitizeWinAnsi(valStr);

        const cellW = colWidths[c];
        let cellText = cleanVal;

        // Check if numeric/currency/percentage for right-alignment
        const isNumeric = /^[-+]?[$€£]?\s*[\d.,]+%?$/.test(cleanVal.trim());
        const cellFont = font;
        const fontSize = 7.5;

        // Truncate if exceeds column width
        while (cellText.length > 1 && safeMeasureText(cellFont, cellText, fontSize) > cellW - 8) {
          cellText = cellText.slice(0, -1);
        }
        if (cellText !== cleanVal && cellText.length > 2) {
          cellText = cellText.slice(0, -1) + '..';
        }

        if (cellText) {
          const textW = safeMeasureText(cellFont, cellText, fontSize);
          const cellX = isNumeric ? colPositions[c] + cellW - textW - 5 : colPositions[c] + 4;

          currentPage!.drawText(cellText, {
            x: cellX,
            y: currentY - rowHeight + 5.5,
            size: fontSize,
            font: cellFont,
            color: rgb(0.15, 0.18, 0.24),
          });
        }

        // Vertical column separator
        if (c > 0) {
          currentPage!.drawLine({
            start: { x: colPositions[c], y: currentY },
            end: { x: colPositions[c], y: currentY - rowHeight },
            thickness: 0.4,
            color: rgb(0.9, 0.92, 0.95),
          });
        }
      }

      currentY -= rowHeight;
    }
  }

  return pdfDoc;
}

/**
 * Converts Markdown text into structured HTML elements
 */
function markdownToHtml(md: string): string {
  if (!md) return '';
  const lines = md.split(/\r?\n/);
  const htmlParts: string[] = [];
  let inList: 'ul' | 'ol' | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (inList) {
        htmlParts.push(`</${inList}>`);
        inList = null;
      }
      continue;
    }

    if (trimmed.startsWith('# ')) {
      if (inList) { htmlParts.push(`</${inList}>`); inList = null; }
      htmlParts.push(`<h1>${trimmed.slice(2)}</h1>`);
      continue;
    }
    if (trimmed.startsWith('## ')) {
      if (inList) { htmlParts.push(`</${inList}>`); inList = null; }
      htmlParts.push(`<h2>${trimmed.slice(3)}</h2>`);
      continue;
    }
    if (trimmed.startsWith('### ')) {
      if (inList) { htmlParts.push(`</${inList}>`); inList = null; }
      htmlParts.push(`<h3>${trimmed.slice(4)}</h3>`);
      continue;
    }
    if (trimmed.startsWith('#### ')) {
      if (inList) { htmlParts.push(`</${inList}>`); inList = null; }
      htmlParts.push(`<h4>${trimmed.slice(5)}</h4>`);
      continue;
    }
    if (trimmed.startsWith('> ')) {
      if (inList) { htmlParts.push(`</${inList}>`); inList = null; }
      htmlParts.push(`<blockquote>${trimmed.slice(2)}</blockquote>`);
      continue;
    }
    if (/^[-*]\s+/.test(trimmed)) {
      if (inList !== 'ul') {
        if (inList) htmlParts.push(`</${inList}>`);
        htmlParts.push('<ul>');
        inList = 'ul';
      }
      const itemText = trimmed.replace(/^[-*]\s+/, '');
      htmlParts.push(`<li>${itemText}</li>`);
      continue;
    }
    if (/^\d+\.\s+/.test(trimmed)) {
      if (inList !== 'ol') {
        if (inList) htmlParts.push(`</${inList}>`);
        htmlParts.push('<ol>');
        inList = 'ol';
      }
      const itemText = trimmed.replace(/^\d+\.\s+/, '');
      htmlParts.push(`<li>${itemText}</li>`);
      continue;
    }

    if (inList) {
      htmlParts.push(`</${inList}>`);
      inList = null;
    }

    let p = trimmed
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.*?)\*/g, '<em>$1</em>')
      .replace(/`(.*?)`/g, '<code>$1</code>')
      .replace(/__(.*?)__/g, '<u>$1</u>')
      .replace(/~~(.*?)~~/g, '<s>$1</s>');
    htmlParts.push(`<p>${p}</p>`);
  }

  if (inList) {
    htmlParts.push(`</${inList}>`);
  }

  return htmlParts.join('\n');
}

/**
 * Basic RTF to HTML parser preserving bold and italics
 */
function rtfToHtml(rtf: string): string {
  if (!rtf) return '';
  let clean = rtf
    .replace(/\\b\s+(.*?)\\b0/g, '<strong>$1</strong>')
    .replace(/\\i\s+(.*?)\\i0/g, '<em>$1</em>')
    .replace(/\\ul\s+(.*?)\\ul0/g, '<u>$1</u>')
    .replace(/\\par\b/g, '</p><p>')
    .replace(/\\[a-zA-Z0-9\-]+ ?/g, ' ')
    .replace(/[{}]/g, '');
  return `<p>${clean.trim()}</p>`;
}

interface StyledToken {
  text: string;
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  isMark: boolean;
  isCode: boolean;
  color: { r: number; g: number; b: number };
  fontSize: number;
}

interface StyledWord {
  word: string;
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  isMark: boolean;
  isCode: boolean;
  color: { r: number; g: number; b: number };
  fontSize: number;
  width: number;
}

/**
 * Converts Microsoft Word (.docx, .doc), Google Docs exports, OpenDocument (.odt),
 * HTML, RTF, and Markdown documents into digitalized, beautifully styled A4 PDF documents.
 * Preserves text formatting (bold, italic, underline, highlight, colors, headings, lists, tables, images).
 */
async function wordDocumentToPdf(file: File, options: ConversionOptions): Promise<PDFDocument> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const italicFont = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);
  const boldItalicFont = await pdfDoc.embedFont(StandardFonts.HelveticaBoldOblique);
  const courierFont = await pdfDoc.embedFont(StandardFonts.Courier);
  const courierBoldFont = await pdfDoc.embedFont(StandardFonts.CourierBold);

  const [pageWidth, pageHeight] = resolvePageDimensions(
    options.pageSize,
    options.pageOrientation === 'landscape'
  );
  const margin = Math.max(12, resolveMargin(options.margins, 36));
  const contentWidth = pageWidth - margin * 2;
  const contentHeight = pageHeight - margin * 2;

  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  let htmlContent = '';

  if (['html', 'htm'].includes(ext) || file.type.includes('html')) {
    htmlContent = await file.text();
  } else if (['md', 'markdown'].includes(ext)) {
    const rawMd = await file.text();
    htmlContent = markdownToHtml(rawMd);
  } else if (ext === 'rtf' || file.type.includes('rtf')) {
    const rawRtf = await file.text();
    htmlContent = rtfToHtml(rawRtf);
  } else {
    // Word DOCX / DOC
    const arrayBuffer = await file.arrayBuffer();

    // 1. Try primary extraction with mammoth.convertToHtml
    try {
      const res = await mammoth.convertToHtml({ arrayBuffer });
      htmlContent = res.value || '';
    } catch (mErr) {
      console.warn('Mammoth convertToHtml failed, attempting extractRawText:', mErr);
      try {
        const rawRes = await mammoth.extractRawText({ arrayBuffer });
        if (rawRes.value) {
          htmlContent = rawRes.value
            .split(/\n\n+/)
            .map((p) => `<p>${p.trim()}</p>`)
            .join('');
        }
      } catch (rawErr) {
        console.warn('Mammoth extractRawText failed:', rawErr);
      }
    }

    // 2. Fallback to direct JSZip word/document.xml extraction
    if (!htmlContent.trim()) {
      try {
        const zip = await JSZip.loadAsync(arrayBuffer);
        const docXmlFile = zip.file('word/document.xml');
        if (docXmlFile) {
          const docXml = await docXmlFile.async('text');
          const pRegex = /<w:p(?:\s+[^>]*)?>(.*?)<\/w:p>/gs;
          const matches = Array.from(docXml.matchAll(pRegex));
          const pList: string[] = [];

          for (const match of matches) {
            const pXml = match[1];
            const tMatches = Array.from(pXml.matchAll(/<w:t(?:\s+[^>]*)?>([^<]*)<\/w:t>/g));
            const pText = tMatches.map((m) => m[1]).join('');
            if (pText.trim().length > 0) {
              const isHeading = /heading|titolo/i.test(pXml);
              const isBold = /<w:b(?:\s+[^>]*)?\/>/i.test(pXml);
              const isItalic = /<w:i(?:\s+[^>]*)?\/>/i.test(pXml);
              let formatted = pText.trim();
              if (isBold) formatted = `<strong>${formatted}</strong>`;
              if (isItalic) formatted = `<em>${formatted}</em>`;

              if (isHeading) {
                pList.push(`<h2>${formatted}</h2>`);
              } else {
                pList.push(`<p>${formatted}</p>`);
              }
            }
          }

          if (pList.length > 0) {
            htmlContent = pList.join('');
          }
        } else {
          // OpenDocument Text (.odt) uses content.xml
          const odtXmlFile = zip.file('content.xml');
          if (odtXmlFile) {
            const odtXml = await odtXmlFile.async('text');
            const pMatches = Array.from(odtXml.matchAll(/<text:(?:p|h)[^>]*>(.*?)<\/text:(?:p|h)>/gs));
            const pList = pMatches
              .map((m) => m[1].replace(/<[^>]+>/g, '').trim())
              .filter(Boolean)
              .map((t) => `<p>${t}</p>`);
            if (pList.length > 0) {
              htmlContent = pList.join('');
            }
          }
        }
      } catch (zipErr) {
        console.warn('JSZip extraction fallback failed:', zipErr);
      }
    }

    // 3. Fallback for legacy binary .doc (Word 97-2003)
    if (!htmlContent.trim()) {
      const uint8 = new Uint8Array(arrayBuffer);
      let collectedChars = '';
      for (let i = 0; i < uint8.length; i++) {
        const b = uint8[i];
        if ((b >= 32 && b <= 126) || (b >= 160 && b <= 255) || b === 10 || b === 13) {
          collectedChars += String.fromCharCode(b);
        } else {
          collectedChars += ' ';
        }
      }

      const sentences = collectedChars.match(/[A-Za-z0-9À-ÿ\s,.:;'"!?-]{6,}/g) || [];
      if (sentences.length > 0) {
        htmlContent = sentences
          .map((s) => s.trim())
          .filter((s) => s.length > 5 && !/\[Content_Types\]|word\/|_rels/i.test(s))
          .map((s) => `<p>${s}</p>`)
          .join('');
      }
    }
  }

  if (!htmlContent.trim()) {
    htmlContent = `<p>(Documento "${file.name}" importato: nessun testo estratto o file protetto da cifratura)</p>`;
  }

  // Sanitize HTML and block any remote URLs, scripts, or external assets
  htmlContent = sanitizeHtmlOffline(htmlContent);

  // Parse HTML into elements
  const parser = new DOMParser();
  const doc = parser.parseFromString(htmlContent, 'text/html');
  const bodyNodes = Array.from(doc.body.childNodes);

  let currentPage: PDFPage | null = null;
  let currentY = 0;
  let pageNum = 1;

  const startNewPage = () => {
    currentPage = pdfDoc.addPage([pageWidth, pageHeight]);
    currentY = pageHeight - margin;

    // Document header banner
    currentPage.drawLine({
      start: { x: margin, y: currentY + 6 },
      end: { x: margin + contentWidth, y: currentY + 6 },
      thickness: 0.8,
      color: rgb(0.85, 0.88, 0.92),
    });

    const headerTitle = sanitizeWinAnsi(`${file.name} • Documento A4 Formattato`);
    try {
      currentPage.drawText(headerTitle, {
        x: margin,
        y: currentY + 12,
        size: 8,
        font: boldFont,
        color: rgb(0.35, 0.4, 0.5),
      });
    } catch {
      // fallback
    }

    pageNum++;
  };

  startNewPage();

  // Helper to ensure vertical space
  const ensureSpace = (neededHeight: number) => {
    if (!currentPage || currentY - neededHeight < margin) {
      startNewPage();
    }
  };

  // Helper font resolver
  const resolveFont = (isBold: boolean, isItalic: boolean, isCode: boolean): PDFFont => {
    if (isCode) return isBold ? courierBoldFont : courierFont;
    if (isBold && isItalic) return boldItalicFont;
    if (isBold) return boldFont;
    if (isItalic) return italicFont;
    return font;
  };

  // Extract styled tokens recursively from DOM tree
  const extractTokens = (
    node: Node,
    state: {
      isBold: boolean;
      isItalic: boolean;
      isUnderline: boolean;
      isMark: boolean;
      isCode: boolean;
      color: { r: number; g: number; b: number };
      fontSize: number;
    },
    tokens: StyledToken[]
  ) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.textContent || '';
      if (raw) {
        tokens.push({
          text: raw,
          ...state,
        });
      }
      return;
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();
      const style = (el.getAttribute('style') || '').toLowerCase();

      let isBold = state.isBold || ['strong', 'b', 'th'].includes(tag);
      if (style.includes('font-weight:bold') || style.includes('font-weight: bold') || style.includes('font-weight: 700')) {
        isBold = true;
      }

      let isItalic = state.isItalic || ['em', 'i'].includes(tag);
      if (style.includes('font-style:italic') || style.includes('font-style: italic')) {
        isItalic = true;
      }

      let isUnderline = state.isUnderline || ['u', 'ins'].includes(tag);
      if (style.includes('text-decoration:underline') || style.includes('text-decoration: underline')) {
        isUnderline = true;
      }

      let isMark = state.isMark || tag === 'mark';
      let isCode = state.isCode || ['code', 'kbd'].includes(tag);

      let color = { ...state.color };
      if (/color\s*:\s*#([0-9a-f]{6})/i.test(style)) {
        const hex = style.match(/color\s*:\s*#([0-9a-f]{6})/i)![1];
        color = {
          r: parseInt(hex.slice(0, 2), 16) / 255,
          g: parseInt(hex.slice(2, 4), 16) / 255,
          b: parseInt(hex.slice(4, 6), 16) / 255,
        };
      }

      let fontSize = state.fontSize;
      if (tag === 'small') fontSize = Math.max(7.5, fontSize - 2);

      for (const child of Array.from(node.childNodes)) {
        extractTokens(child, { isBold, isItalic, isUnderline, isMark, isCode, color, fontSize }, tokens);
      }
    }
  };

  // Render styled tokens with line wrapping, exact font weight, italics, underline, and highlight
  const renderStyledTokens = (
    tokens: StyledToken[],
    defaultFontSize = 10,
    lineHeight = 14.5,
    indent = 0,
    bulletPrefix?: string
  ) => {
    // 1. Break tokens into word tokens
    const words: StyledWord[] = [];
    for (const token of tokens) {
      const clean = sanitizeWinAnsi(token.text);
      if (!clean) continue;

      const rawWords = clean.split(/\s+/).filter(Boolean);
      for (const rw of rawWords) {
        const wFont = resolveFont(token.isBold, token.isItalic, token.isCode);
        const wSize = token.fontSize || defaultFontSize;
        const width = safeMeasureText(wFont, rw, wSize);
        words.push({
          word: rw,
          isBold: token.isBold,
          isItalic: token.isItalic,
          isUnderline: token.isUnderline,
          isMark: token.isMark,
          isCode: token.isCode,
          color: token.color,
          fontSize: wSize,
          width,
        });
      }
    }

    if (words.length === 0) return;

    const availableWidth = contentWidth - indent;
    const lines: StyledWord[][] = [];
    let currentLine: StyledWord[] = [];
    let currentLineWidth = 0;

    for (const word of words) {
      const wFont = resolveFont(word.isBold, word.isItalic, word.isCode);
      const spaceWidth = safeMeasureText(wFont, ' ', word.fontSize);

      if (currentLine.length === 0) {
        currentLine.push(word);
        currentLineWidth = word.width;
      } else if (currentLineWidth + spaceWidth + word.width <= availableWidth) {
        currentLine.push(word);
        currentLineWidth += spaceWidth + word.width;
      } else {
        lines.push(currentLine);
        currentLine = [word];
        currentLineWidth = word.width;
      }
    }

    if (currentLine.length > 0) {
      lines.push(currentLine);
    }

    // 2. Draw lines onto page
    ensureSpace(lines.length * lineHeight + 4);

    for (let lIdx = 0; lIdx < lines.length; lIdx++) {
      const line = lines[lIdx];
      let curX = margin + indent;

      // Draw bullet on first line if requested
      if (lIdx === 0 && bulletPrefix) {
        currentPage!.drawText(bulletPrefix, {
          x: margin + Math.max(0, indent - 12),
          y: currentY,
          size: defaultFontSize,
          font: boldFont,
          color: rgb(0.2, 0.25, 0.35),
        });
      }

      for (let wIdx = 0; wIdx < line.length; wIdx++) {
        const item = line[wIdx];
        const itemFont = resolveFont(item.isBold, item.isItalic, item.isCode);
        const itemSize = item.fontSize;

        // Draw highlight background box if marked
        if (item.isMark) {
          currentPage!.drawRectangle({
            x: curX - 1,
            y: currentY - 2,
            width: item.width + 2,
            height: itemSize + 4,
            color: rgb(0.99, 0.94, 0.54), // Subtle yellow highlight
          });
        }

        // Draw text
        currentPage!.drawText(item.word, {
          x: curX,
          y: currentY,
          size: itemSize,
          font: itemFont,
          color: rgb(item.color.r, item.color.g, item.color.b),
        });

        // Draw underline
        if (item.isUnderline) {
          currentPage!.drawLine({
            start: { x: curX, y: currentY - 2 },
            end: { x: curX + item.width, y: currentY - 2 },
            thickness: 0.7,
            color: rgb(item.color.r, item.color.g, item.color.b),
          });
        }

        const spaceW = safeMeasureText(itemFont, ' ', itemSize);
        curX += item.width + spaceW;
      }

      currentY -= lineHeight;
    }
  };

  // Helper to render an embedded table with formatting & text wrapping
  const renderEmbeddedTable = (tableEl: HTMLTableElement) => {
    const tableRows = Array.from(tableEl.querySelectorAll('tr'));
    if (tableRows.length === 0) return;

    interface CellData {
      text: string;
      isHeader: boolean;
      tokens: StyledToken[];
    }

    const grid: CellData[][] = [];
    let maxCols = 0;

    for (const tr of tableRows) {
      const cells = Array.from(tr.querySelectorAll('th, td'));
      const rowData: CellData[] = [];

      for (const c of cells) {
        const isHeader = c.tagName.toLowerCase() === 'th';
        const cellTokens: StyledToken[] = [];
        extractTokens(
          c,
          {
            isBold: isHeader,
            isItalic: false,
            isUnderline: false,
            isMark: false,
            isCode: false,
            color: isHeader ? { r: 1, g: 1, b: 1 } : { r: 0.15, g: 0.18, b: 0.24 },
            fontSize: 8,
          },
          cellTokens
        );
        rowData.push({
          text: sanitizeWinAnsi(c.textContent || '').trim(),
          isHeader,
          tokens: cellTokens,
        });
      }

      grid.push(rowData);
      maxCols = Math.max(maxCols, rowData.length);
    }

    if (maxCols === 0) return;

    const colWidth = contentWidth / maxCols;
    const rowH = 20;

    ensureSpace(rowH * 2 + 10);
    currentY -= 6;

    for (let r = 0; r < grid.length; r++) {
      ensureSpace(rowH);
      const row = grid[r];
      const isHeaderRow = r === 0 || row.some((c) => c.isHeader);

      // Row background
      currentPage!.drawRectangle({
        x: margin,
        y: currentY - rowH,
        width: contentWidth,
        height: rowH,
        color: isHeaderRow ? rgb(0.1, 0.14, 0.22) : r % 2 === 0 ? rgb(0.96, 0.98, 1.0) : rgb(1, 1, 1),
      });

      // Bottom border
      currentPage!.drawLine({
        start: { x: margin, y: currentY - rowH },
        end: { x: margin + contentWidth, y: currentY - rowH },
        thickness: 0.5,
        color: rgb(0.85, 0.88, 0.92),
      });

      for (let c = 0; c < maxCols; c++) {
        const cell = row[c];
        const cellText = cell ? cell.text : '';
        const isH = isHeaderRow || (cell && cell.isHeader);
        const cellFont = isH ? boldFont : font;
        const cellColor = isH ? rgb(1, 1, 1) : rgb(0.15, 0.18, 0.24);

        let dispText = cellText;
        while (dispText.length > 1 && safeMeasureText(cellFont, dispText, 8) > colWidth - 8) {
          dispText = dispText.slice(0, -1);
        }
        if (dispText !== cellText && dispText.length > 2) {
          dispText = dispText.slice(0, -1) + '..';
        }

        if (dispText) {
          currentPage!.drawText(dispText, {
            x: margin + c * colWidth + 4,
            y: currentY - rowH + 6,
            size: 8,
            font: cellFont,
            color: cellColor,
          });
        }

        if (c > 0) {
          currentPage!.drawLine({
            start: { x: margin + c * colWidth, y: currentY },
            end: { x: margin + c * colWidth, y: currentY - rowH },
            thickness: 0.4,
            color: isHeaderRow ? rgb(0.2, 0.25, 0.35) : rgb(0.88, 0.9, 0.94),
          });
        }
      }

      currentY -= rowH;
    }

    currentY -= 8; // Spacing after table
  };

  // Helper to render embedded base64 images inside Word / HTML documents
  const renderEmbeddedImage = async (imgEl: HTMLImageElement) => {
    const src = imgEl.getAttribute('src') || '';
    if (!src.startsWith('data:image/')) return;

    try {
      const parts = src.split(',');
      if (parts.length > 1) {
        const mime = parts[0].split(';')[0].replace('data:', '');
        const b64 = parts[1];
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

        let embeddedImg;
        if (mime.includes('png')) {
          embeddedImg = await pdfDoc.embedPng(bytes);
        } else if (mime.includes('jpeg') || mime.includes('jpg')) {
          embeddedImg = await pdfDoc.embedJpg(bytes);
        }

        if (embeddedImg) {
          const dims = embeddedImg.scaleToFit(contentWidth, 340);
          ensureSpace(dims.height + 16);
          currentY -= 6;
          currentPage!.drawImage(embeddedImg, {
            x: margin + (contentWidth - dims.width) / 2,
            y: currentY - dims.height,
            width: dims.width,
            height: dims.height,
          });
          currentY -= dims.height + 12;
        }
      }
    } catch (imgErr) {
      console.warn('Word embedded image render error:', imgErr);
    }
  };

  // Render elements sequentially preserving exact formatting
  for (const node of bodyNodes) {
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as HTMLElement;
    const tagName = el.tagName.toLowerCase();

    if (tagName === 'h1') {
      const tokens: StyledToken[] = [];
      extractTokens(el, { isBold: true, isItalic: false, isUnderline: false, isMark: false, isCode: false, color: { r: 0.06, g: 0.1, b: 0.18 }, fontSize: 16 }, tokens);
      currentY -= 12;
      renderStyledTokens(tokens, 16, 22, 0);
      currentY -= 8;
    } else if (tagName === 'h2') {
      const tokens: StyledToken[] = [];
      extractTokens(el, { isBold: true, isItalic: false, isUnderline: false, isMark: false, isCode: false, color: { r: 0.1, g: 0.14, b: 0.22 }, fontSize: 13 }, tokens);
      currentY -= 10;
      renderStyledTokens(tokens, 13, 18, 0);
      currentY -= 6;
    } else if (tagName === 'h3' || tagName === 'h4') {
      const tokens: StyledToken[] = [];
      extractTokens(el, { isBold: true, isItalic: false, isUnderline: false, isMark: false, isCode: false, color: { r: 0.14, g: 0.18, b: 0.26 }, fontSize: 11 }, tokens);
      currentY -= 8;
      renderStyledTokens(tokens, 11, 15, 0);
      currentY -= 4;
    } else if (tagName === 'table') {
      renderEmbeddedTable(el as HTMLTableElement);
    } else if (tagName === 'img') {
      await renderEmbeddedImage(el as HTMLImageElement);
    } else if (tagName === 'ul' || tagName === 'ol') {
      const items = Array.from(el.querySelectorAll('li'));
      for (let idx = 0; idx < items.length; idx++) {
        const itemEl = items[idx];
        const tokens: StyledToken[] = [];
        extractTokens(itemEl, { isBold: false, isItalic: false, isUnderline: false, isMark: false, isCode: false, color: { r: 0.15, g: 0.18, b: 0.24 }, fontSize: 9.5 }, tokens);
        const bulletSymbol = tagName === 'ol' ? `${idx + 1}.` : '•';
        renderStyledTokens(tokens, 9.5, 14, 14, bulletSymbol);
      }
      currentY -= 5;
    } else if (tagName === 'blockquote') {
      const tokens: StyledToken[] = [];
      extractTokens(el, { isBold: false, isItalic: true, isUnderline: false, isMark: false, isCode: false, color: { r: 0.28, g: 0.33, b: 0.4 }, fontSize: 9.5 }, tokens);
      const startY = currentY;
      currentY -= 4;
      renderStyledTokens(tokens, 9.5, 14.5, 16);

      // Draw red/rose vertical accent bar on left
      const barHeight = Math.max(16, startY - currentY);
      currentPage!.drawRectangle({
        x: margin + 4,
        y: currentY + 4,
        width: 2.5,
        height: barHeight,
        color: rgb(0.88, 0.12, 0.28),
      });
      currentY -= 6;
    } else if (tagName === 'hr') {
      ensureSpace(14);
      currentPage!.drawLine({
        start: { x: margin, y: currentY - 6 },
        end: { x: margin + contentWidth, y: currentY - 6 },
        thickness: 0.7,
        color: rgb(0.85, 0.88, 0.92),
      });
      currentY -= 14;
    } else {
      // Standard paragraph <p> or div with rich inline formatting
      const tokens: StyledToken[] = [];
      extractTokens(el, { isBold: false, isItalic: false, isUnderline: false, isMark: false, isCode: false, color: { r: 0.15, g: 0.18, b: 0.24 }, fontSize: 10 }, tokens);

      if (tokens.length > 0 && tokens.some((t) => t.text.trim().length > 0)) {
        renderStyledTokens(tokens, 10, 14.5, 0);
        currentY -= 6; // Spacing after paragraph
      } else {
        currentY -= 8;
      }
    }
  }

  return pdfDoc;
}

/**
 * Converts Microsoft PowerPoint (.pptx, .ppt) and OpenDocument presentations (.odp)
 * into clean, digitalized A4 slide pages without ever outputting raw or encrypted binary characters.
 */
async function presentationToPdf(file: File, options: ConversionOptions): Promise<PDFDocument> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const [pageWidth, pageHeight] = resolvePageDimensions(
    options.pageSize,
    options.pageOrientation !== 'portrait'
  );
  const margin = Math.max(14, resolveMargin(options.margins, 40));
  const contentWidth = pageWidth - margin * 2;

  const arrayBuffer = await file.arrayBuffer();

  interface ParsedSlide {
    title: string;
    items: string[];
    tables: string[][];
  }

  const slides: ParsedSlide[] = [];

  // Extract slides via JSZip
  try {
    const zip = await JSZip.loadAsync(arrayBuffer);
    const slideKeys = Object.keys(zip.files).filter((k) => k.startsWith('ppt/slides/slide') && k.endsWith('.xml'));

    slideKeys.sort((a, b) => {
      const numA = parseInt(a.replace(/[^0-9]/g, ''), 10) || 0;
      const numB = parseInt(b.replace(/[^0-9]/g, ''), 10) || 0;
      return numA - numB;
    });

    for (const key of slideKeys) {
      const xml = await zip.files[key].async('text');
      const textMatches = Array.from(xml.matchAll(/<a:t[^>]*>([^<]*)<\/a:t>/g)).map((m) => m[1].trim()).filter(Boolean);

      // Extract tables
      const tables: string[][] = [];
      const tblMatches = Array.from(xml.matchAll(/<a:tbl[^>]*>(.*?)<\/a:tbl>/gs));
      for (const tbl of tblMatches) {
        const rows = Array.from(tbl[1].matchAll(/<a:tr[^>]*>(.*?)<\/a:tr>/gs));
        for (const row of rows) {
          const cells = Array.from(row[1].matchAll(/<a:tc[^>]*>.*?<a:t[^>]*>([^<]*)<\/a:t>.*?<\/a:tc>/gs)).map((c) => c[1].trim());
          if (cells.length > 0) {
            tables.push(cells);
          }
        }
      }

      if (textMatches.length > 0 || tables.length > 0) {
        const title = textMatches.length > 0 ? textMatches[0] : 'Diapositiva';
        const items = textMatches.length > 1 ? textMatches.slice(1) : [];
        slides.push({ title, items, tables });
      }
    }

    // OpenDocument Presentation (.odp) uses content.xml with <draw:page>
    if (slides.length === 0) {
      const odpContent = await zip.file('content.xml')?.async('text');
      if (odpContent) {
        const pageMatches = Array.from(odpContent.matchAll(/<draw:page[^>]*>(.*?)<\/draw:page>/gs));
        for (let i = 0; i < pageMatches.length; i++) {
          const texts = Array.from(pageMatches[i][1].matchAll(/<text:(?:p|h)[^>]*>(.*?)<\/text:(?:p|h)>/gs))
            .map((m) => m[1].replace(/<[^>]+>/g, '').trim())
            .filter(Boolean);
          if (texts.length > 0) {
            slides.push({
              title: texts[0],
              items: texts.slice(1),
              tables: [],
            });
          }
        }
      }
    }
  } catch (zipErr) {
    console.warn('JSZip PPTX extraction fallback:', zipErr);
  }

  // Fallback if no slides found: extract printable sentences safely, never raw zip bytes
  if (slides.length === 0) {
    const uint8 = new Uint8Array(arrayBuffer);
    let collectedChars = '';
    for (let i = 0; i < uint8.length; i++) {
      const b = uint8[i];
      if ((b >= 32 && b <= 126) || (b >= 160 && b <= 255) || b === 10 || b === 13) {
        collectedChars += String.fromCharCode(b);
      } else {
        collectedChars += ' ';
      }
    }

    const sentences = collectedChars.match(/[A-Za-z0-9À-ÿ\s,.:;'"!?-]{6,}/g) || [];
    const valid = sentences
      .map((s) => s.trim())
      .filter((s) => s.length > 5 && !/\[Content_Types\]|ppt\/|_rels/i.test(s));

    if (valid.length > 0) {
      for (let i = 0; i < valid.length; i += 5) {
        const chunk = valid.slice(i, i + 5);
        slides.push({
          title: chunk[0] || 'Sezione Diapositiva',
          items: chunk.slice(1),
          tables: [],
        });
      }
    }
  }

  if (slides.length === 0) {
    slides.push({
      title: file.name.replace(/\.[^/.]+$/, ''),
      items: ['Presentazione importata: contenuto non estratto o protetto da password.'],
      tables: [],
    });
  }

  for (let sIdx = 0; sIdx < slides.length; sIdx++) {
    const slide = slides[sIdx];
    const page = pdfDoc.addPage([pageWidth, pageHeight]);

    // Header Banner
    page.drawRectangle({
      x: margin,
      y: pageHeight - margin - 44,
      width: contentWidth,
      height: 44,
      color: rgb(0.1, 0.14, 0.22),
    });

    const badgeText = sanitizeWinAnsi(`DIAPOSITIVA ${sIdx + 1} DI ${slides.length}`);
    page.drawText(badgeText, {
      x: margin + 14,
      y: pageHeight - margin - 18,
      size: 8,
      font: boldFont,
      color: rgb(0.9, 0.2, 0.35),
    });

    const titleText = sanitizeWinAnsi(slide.title);
    let safeTitle = titleText;
    while (safeTitle.length > 1 && safeMeasureText(boldFont, safeTitle, 13) > contentWidth - 40) {
      safeTitle = safeTitle.slice(0, -1);
    }
    page.drawText(safeTitle, {
      x: margin + 14,
      y: pageHeight - margin - 35,
      size: 13,
      font: boldFont,
      color: rgb(1, 1, 1),
    });

    let currentY = pageHeight - margin - 65;

    // Bullet points
    for (const item of slide.items) {
      if (currentY < margin + 40) break;
      const cleanItem = sanitizeWinAnsi(item);
      const lines = wrapTextToWidth(`*  ${cleanItem}`, font, 11, contentWidth - 30);

      for (let l = 0; l < lines.length; l++) {
        if (currentY < margin + 30) break;
        page.drawText(lines[l], {
          x: margin + (l === 0 ? 14 : 26),
          y: currentY,
          size: 11,
          font,
          color: rgb(0.18, 0.22, 0.28),
        });
        currentY -= 17;
      }
      currentY -= 4;
    }

    // Tables
    if (slide.tables.length > 0 && currentY > margin + 50) {
      const maxCols = Math.max(...slide.tables.map((r) => r.length));
      if (maxCols > 0) {
        const colW = (contentWidth - 28) / maxCols;
        const rowH = 18;
        currentY -= 10;

        for (let r = 0; r < Math.min(slide.tables.length, 6); r++) {
          if (currentY < margin + 20) break;
          const row = slide.tables[r];
          const isH = r === 0;

          page.drawRectangle({
            x: margin + 14,
            y: currentY - rowH,
            width: contentWidth - 28,
            height: rowH,
            color: isH ? rgb(0.15, 0.2, 0.3) : r % 2 === 0 ? rgb(0.96, 0.97, 0.99) : rgb(1, 1, 1),
          });

          for (let c = 0; c < row.length; c++) {
            const cellVal = sanitizeWinAnsi(row[c]);
            page.drawText(cellVal.slice(0, 25), {
              x: margin + 14 + c * colW + 4,
              y: currentY - rowH + 5,
              size: 8,
              font: isH ? boldFont : font,
              color: isH ? rgb(1, 1, 1) : rgb(0.2, 0.2, 0.2),
            });
          }
          currentY -= rowH;
        }
      }
    }

    // Footer
    page.drawLine({
      start: { x: margin, y: margin + 18 },
      end: { x: margin + contentWidth, y: margin + 18 },
      thickness: 0.6,
      color: rgb(0.85, 0.88, 0.92),
    });

    page.drawText(sanitizeWinAnsi(`${file.name} • AontasPDF Slide Digitalizzata`), {
      x: margin,
      y: margin + 6,
      size: 7.5,
      font,
      color: rgb(0.5, 0.55, 0.6),
    });

    page.drawText(sanitizeWinAnsi(`Pagina ${sIdx + 1} di ${slides.length}`), {
      x: margin + contentWidth - 80,
      y: margin + 6,
      size: 7.5,
      font,
      color: rgb(0.5, 0.55, 0.6),
    });
  }

  return pdfDoc;
}

/**
 * Converts text, markdown, code, json, xml into clean digitalized A4 pages
 */
async function textOrCodeToPdf(
  file: File,
  category: ProcessFileItem['category'],
  options: ConversionOptions
): Promise<PDFDocument> {
  const rawText = await file.text();
  const rawLines = rawText.split(/\r?\n/);

  const pdfDoc = await PDFDocument.create();
  const isCode = category === 'code';
  const font = await pdfDoc.embedFont(isCode ? StandardFonts.Courier : StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(isCode ? StandardFonts.CourierBold : StandardFonts.HelveticaBold);

  const [pageWidth, pageHeight] = resolvePageDimensions(
    options.pageSize,
    options.pageOrientation === 'landscape'
  );
  const margin = Math.max(12, resolveMargin(options.margins, 36));
  const contentWidth = pageWidth - margin * 2;
  const contentHeight = pageHeight - margin * 2;

  const fontSize = isCode ? 8.5 : 10;
  const lineHeight = fontSize * 1.45;
  const maxLinesPerPage = Math.floor((contentHeight - 40) / lineHeight);

  const wrappedLines: string[] = [];

  for (const rawLine of rawLines) {
    const sanitized = sanitizeWinAnsi(rawLine);
    if (!sanitized) {
      wrappedLines.push('');
      continue;
    }

    if (isCode) {
      const chunks = sanitized.match(/.{1,95}/g) || [sanitized];
      wrappedLines.push(...chunks);
    } else {
      const chunks = wrapTextToWidth(sanitized, font, fontSize, contentWidth);
      wrappedLines.push(...chunks);
    }
  }

  const totalPages = Math.max(1, Math.ceil(wrappedLines.length / maxLinesPerPage));

  for (let p = 0; p < totalPages; p++) {
    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    const startIdx = p * maxLinesPerPage;
    const pageSlice = wrappedLines.slice(startIdx, startIdx + maxLinesPerPage);

    // Header divider line
    page.drawRectangle({
      x: margin,
      y: pageHeight - margin + 6,
      width: contentWidth,
      height: 0.8,
      color: rgb(0.82, 0.85, 0.9),
    });

    const sanitizedFileName = sanitizeWinAnsi(`${file.name} (Pag. ${p + 1}/${totalPages})`);
    try {
      page.drawText(sanitizedFileName, {
        x: margin,
        y: pageHeight - margin + 12,
        size: 8,
        font: boldFont,
        color: rgb(0.4, 0.45, 0.55),
      });
    } catch {
      // fallback
    }

    let currentY = pageHeight - margin - 15;

    for (const line of pageSlice) {
      if (line.trim().length > 0) {
        const isHeader = line.startsWith('#');
        const drawFont = isHeader ? boldFont : font;
        const drawSize = isHeader ? fontSize + 1.5 : fontSize;
        const cleanLine = isHeader ? line.replace(/^#+\s*/, '') : line;

        try {
          page.drawText(cleanLine, {
            x: margin,
            y: currentY,
            size: drawSize,
            font: drawFont,
            color: isHeader ? rgb(0.12, 0.16, 0.24) : rgb(0.18, 0.2, 0.24),
          });
        } catch {
          const asciiOnly = cleanLine.replace(/[^\x20-\x7E]/g, '?');
          page.drawText(asciiOnly, {
            x: margin,
            y: currentY,
            size: drawSize,
            font: drawFont,
            color: rgb(0.2, 0.2, 0.2),
          });
        }
      }
      currentY -= lineHeight;
    }
  }

  return pdfDoc;
}

/**
 * Creates an informative warning page inside the PDF if an individual file could not be merged
 */
async function createErrorPlaceholderPage(fileName: string, errorMessage: string): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const boldFont = await doc.embedFont(StandardFonts.HelveticaBold);

  page.drawRectangle({
    x: 40,
    y: 720,
    width: 515.28,
    height: 70,
    color: rgb(0.99, 0.94, 0.94),
    borderColor: rgb(0.88, 0.2, 0.25),
    borderWidth: 1,
  });

  page.drawText('AVVISO DI CONVERSIONE FILE', {
    x: 55,
    y: 765,
    size: 11,
    font: boldFont,
    color: rgb(0.8, 0.1, 0.15),
  });

  page.drawText(sanitizeWinAnsi(`Il file originale "${fileName}" non e' stato integrato`), {
    x: 55,
    y: 745,
    size: 9.5,
    font: boldFont,
    color: rgb(0.3, 0.1, 0.1),
  });

  page.drawText(sanitizeWinAnsi(`Motivo: ${errorMessage}`), {
    x: 55,
    y: 730,
    size: 8.5,
    font,
    color: rgb(0.5, 0.2, 0.2),
  });

  page.drawText(
    sanitizeWinAnsi('I restanti file del lotto sono stati convertiti e uniti correttamente nel documento.'),
    {
      x: 40,
      y: 690,
      size: 9,
      font,
      color: rgb(0.4, 0.45, 0.5),
    }
  );

  return doc;
}

/**
 * Main merge and convert engine:
 * - NO LIMIT on file count or total size.
 * - Excel converted to actual structured tables.
 * - Word / Google Docs converted to styled A4 pages with paragraphs, headings, and tables.
 * - Sequential memory-conscious processing with intermediate cleanup.
 * - Yields to UI event loop to keep the browser responsive.
 */
export async function mergeAndConvertFiles(
  items: ProcessFileItem[],
  options: ConversionOptions,
  onProgress?: (progress: number, currentItemName: string) => void
): Promise<MergeResult> {
  if (!items || items.length === 0) {
    throw new Error('Nessun file selezionato per la conversione.');
  }

  const mergedPdf = await PDFDocument.create();
  const totalItems = items.length;
  const errors: { fileName: string; error: string }[] = [];
  let successfulFiles = 0;

  for (let i = 0; i < totalItems; i++) {
    const item = items[i];
    const currentPercent = Math.round((i / totalItems) * 88);
    onProgress?.(currentPercent, `Elaborazione ${i + 1}/${totalItems}: ${item.name}`);

    // Yield control to event loop to allow GC and keep UI responsive
    await new Promise((resolve) => setTimeout(resolve, 10));

    try {
      const ext = item.extension?.toLowerCase() || item.name.split('.').pop()?.toLowerCase() || '';
      if (ext === 'doc' || ext === 'ppt') {
        throw new Error(
          `Formato legacy .${ext.toUpperCase()} non supportato. Salva il file come .${
            ext === 'doc' ? 'DOCX' : 'PPTX'
          } e riprova.`
        );
      }

      let docToMerge: PDFDocument;

      if (item.category === 'pdf') {
        const arrayBuffer = await item.file.arrayBuffer();
        try {
          docToMerge = await PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
        } catch (pdfLoadErr: any) {
          throw new Error(`File PDF non leggibile o protetto da password (${pdfLoadErr.message || 'Errore'})`);
        }
      } else if (item.category === 'image') {
        docToMerge = await imageToPdf(item.file, options);
      } else if (item.category === 'spreadsheet') {
        docToMerge = await spreadsheetToPdf(item.file, options);
      } else if (item.category === 'presentation') {
        docToMerge = await presentationToPdf(item.file, options);
      } else if (item.category === 'document' && ext !== 'txt') {
        docToMerge = await wordDocumentToPdf(item.file, options);
      } else {
        docToMerge = await textOrCodeToPdf(item.file, item.category, options);
      }

      const totalPages = docToMerge.getPageCount();
      const pageIndices = parsePageRange(item.selectedPages || 'all', totalPages);
      const copiedPages = await mergedPdf.copyPages(docToMerge, pageIndices);

      for (const page of copiedPages) {
        if (item.rotation) {
          page.setRotation(degrees((page.getRotation().angle + item.rotation) % 360));
        }
        mergedPdf.addPage(page);
      }

      successfulFiles++;
    } catch (fileErr: any) {
      console.warn('Errore durante elaborazione file nel lotto.');
      const errorMsg = fileErr.message || 'Errore di lettura o decodifica';
      errors.push({ fileName: item.name, error: errorMsg });

      try {
        const errorDoc = await createErrorPlaceholderPage(item.name, errorMsg);
        const [errPage] = await mergedPdf.copyPages(errorDoc, [0]);
        mergedPdf.addPage(errPage);
      } catch {
        // continue
      }
    }
  }

  if (mergedPdf.getPageCount() === 0) {
    throw new Error('Nessun file è stato convertito con successo. Verifica che i file non siano protetti o corrotti.');
  }

  onProgress?.(90, 'Applicazione opzioni di sicurezza, filigrana e numerazione...');
  await new Promise((resolve) => setTimeout(resolve, 10));

  // Apply Watermark if enabled
  if (options.watermark.enabled && options.watermark.text.trim()) {
    try {
      const font = await mergedPdf.embedFont(StandardFonts.HelveticaBold);
      const pages = mergedPdf.getPages();
      const watermarkText = sanitizeWinAnsi(options.watermark.text);
      const fontSize = options.watermark.fontSize || 42;
      const opacity = options.watermark.opacity || 0.25;
      const rotDeg = options.watermark.rotation || 45;
      const wmColor = parseHexRgb(options.watermark.color);

      for (const page of pages) {
        const { width, height } = page.getSize();
        const textWidth = safeMeasureText(font, watermarkText, fontSize);

        if (options.watermark.layout === 'tile') {
          for (let x = -50; x < width + 100; x += textWidth + 80) {
            for (let y = -50; y < height + 100; y += 120) {
              page.drawText(watermarkText, {
                x,
                y,
                size: fontSize * 0.7,
                font,
                color: wmColor,
                opacity: opacity * 0.8,
                rotate: degrees(rotDeg),
              });
            }
          }
        } else {
          const cx = Math.max(20, width / 2 - (textWidth / 2) * Math.cos((rotDeg * Math.PI) / 180));
          const cy = height / 2;
          page.drawText(watermarkText, {
            x: cx,
            y: cy,
            size: fontSize,
            font,
            color: wmColor,
            opacity,
            rotate: degrees(rotDeg),
          });
        }
      }
    } catch (wmErr) {
      console.warn('Errore filigrana:', wmErr);
    }
  }

  // Apply Page Numbering if enabled
  if (options.pageNumber.enabled) {
    try {
      const font = await mergedPdf.embedFont(StandardFonts.Helvetica);
      const pages = mergedPdf.getPages();
      const total = pages.length;

      for (let idx = 0; idx < total; idx++) {
        const page = pages[idx];
        const { width, height } = page.getSize();
        const pageNumText =
          options.pageNumber.format === 'page_of_total'
            ? `Pagina ${idx + 1} di ${total}`
            : options.pageNumber.format === 'roman'
            ? toRoman(idx + 1)
            : `${idx + 1}`;

        const fontSize = options.pageNumber.fontSize || 9;
        const textWidth = safeMeasureText(font, pageNumText, fontSize);

        let x = (width - textWidth) / 2;
        let y = 18;

        if (options.pageNumber.position === 'bottom-right') {
          x = width - textWidth - 32;
        } else if (options.pageNumber.position === 'bottom-left') {
          x = 32;
        } else if (options.pageNumber.position === 'top-right') {
          x = width - textWidth - 32;
          y = height - 24;
        }

        page.drawText(pageNumText, {
          x,
          y,
          size: fontSize,
          font,
          color: rgb(0.4, 0.45, 0.5),
        });
      }
    } catch (pnErr) {
      console.warn('Errore numerazione pagine:', pnErr);
    }
  }

  // Apply or strip document metadata (stripMetadata is true by default for privacy)
  if (options.stripMetadata !== false) {
    stripPdfMetadata(mergedPdf);
  } else {
    try {
      mergedPdf.setTitle(sanitizeWinAnsi(options.outputFileName.replace(/\.pdf$/i, '')));
      mergedPdf.setCreator('AontasPDF Suite (Local High-Resolution Engine)');
      mergedPdf.setProducer('AontasPDF x64 Engine');
      mergedPdf.setCreationDate(new Date());
    } catch {
      // metadata fallback
    }
  }

  onProgress?.(96, 'Compressione e serializzazione finale PDF...');
  await new Promise((resolve) => setTimeout(resolve, 10));

  let pdfBytes: Uint8Array = await mergedPdf.save();

  // Apply real AES-256 PDF encryption if enabled
  if (options.security?.enabled) {
    const userPwd = options.security.userPassword?.trim() || '';
    const ownerPwd = options.security.ownerPassword?.trim() || userPwd;
    if (!userPwd) {
      throw new Error('Protezione con password attiva ma nessuna password inserita.');
    }
    onProgress?.(98, 'Crittografia AES-256 locale in corso...');
    pdfBytes = await encryptPdfBytes(pdfBytes, userPwd, ownerPwd, {
      allowPrinting: options.security.allowPrinting,
      allowCopying: options.security.allowCopying,
      allowModifying: options.security.allowModifying,
    });
  }

  onProgress?.(100, 'Conversione completata!');

  return {
    pdfBytes,
    processedCount: successfulFiles,
    totalCount: totalItems,
    errors,
  };
}

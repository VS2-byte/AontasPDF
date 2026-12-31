import JSZip from 'jszip';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import { loadPDFDocument, extractTextFromPDF } from './pdfModifier';
import { sanitizeHtmlOffline } from './privacySanitizer';

export interface ConvertedPage {
  pageNumber: number;
  title: string;
  html: string;
  summary?: string;
}

export interface LocalConversionResult {
  documentTitle: string;
  totalPages: number;
  pages: ConvertedPage[];
  printableHtml: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function extractPptxContent(
  buffer: ArrayBuffer
): Promise<{ slideIndex: number; title: string; texts: string[]; tables: string[][][] }[]> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const slideFiles = Object.keys(zip.files).filter(
      (f) => f.startsWith('ppt/slides/slide') && f.endsWith('.xml')
    );

    slideFiles.sort((a, b) => {
      const numA = parseInt(a.replace(/[^0-9]/g, ''), 10) || 0;
      const numB = parseInt(b.replace(/[^0-9]/g, ''), 10) || 0;
      return numA - numB;
    });

    const extractedSlides: {
      slideIndex: number;
      title: string;
      texts: string[];
      tables: string[][][];
    }[] = [];

    for (let idx = 0; idx < slideFiles.length; idx++) {
      const slidePath = slideFiles[idx];
      const xml = await zip.files[slidePath].async('text');

      const tMatches = Array.from(xml.matchAll(/<a:t[^>]*>([^<]*)<\/a:t>/g))
        .map((m) => m[1].trim())
        .filter(Boolean);

      const tables: string[][][] = [];
      const tblMatches = Array.from(xml.matchAll(/<a:tbl[^>]*>(.*?)<\/a:tbl>/gs));
      for (const tblMatch of tblMatches) {
        const tblXml = tblMatch[1];
        const tableRows: string[][] = [];
        const trMatches = Array.from(tblXml.matchAll(/<a:tr[^>]*>(.*?)<\/a:tr>/gs));
        for (const trMatch of trMatches) {
          const rowCells = Array.from(trMatch[1].matchAll(/<a:tc[^>]*>(.*?)<\/a:tc>/gs)).map(
            (tc) =>
              Array.from(tc[1].matchAll(/<a:t[^>]*>([^<]*)<\/a:t>/g))
                .map((t) => t[1].trim())
                .filter(Boolean)
                .join(' ')
          );
          if (rowCells.length > 0) {
            tableRows.push(rowCells);
          }
        }
        if (tableRows.length > 0) {
          tables.push(tableRows);
        }
      }

      const title = tMatches.length > 0 ? tMatches[0] : `Diapositiva ${idx + 1}`;
      const texts = tMatches.length > 1 ? tMatches.slice(1) : [];

      extractedSlides.push({
        slideIndex: idx + 1,
        title,
        texts,
        tables,
      });
    }

    return extractedSlides;
  } catch (err) {
    console.warn('Errore estrazione PPTX:', err);
    return [];
  }
}

async function extractDocxContent(buffer: ArrayBuffer): Promise<string> {
  try {
    const res = await mammoth.convertToHtml({ arrayBuffer: buffer });
    if (res.value && res.value.trim().length > 0) {
      return res.value;
    }
  } catch (err) {
    console.warn('Mammoth conversion fallback:', err);
  }

  try {
    const zip = await JSZip.loadAsync(buffer);
    const docXml = await zip.file('word/document.xml')?.async('text');
    if (docXml) {
      const pMatches = Array.from(docXml.matchAll(/<w:p(?:\s+[^>]*)?>(.*?)<\/w:p>/gs));
      const paragraphs = pMatches
        .map((m) =>
          Array.from(m[1].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g))
            .map((t) => t[1])
            .join('')
        )
        .filter((p) => p.trim().length > 0);
      return paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n');
    }
  } catch (err) {
    console.warn('JSZip document.xml fallback:', err);
  }

  return '';
}

function extractSpreadsheetContent(
  buffer: ArrayBuffer
): { sheetName: string; rows: string[][] }[] {
  try {
    const wb = XLSX.read(buffer, { type: 'array' });
    const results: { sheetName: string; rows: string[][] }[] = [];

    for (const sheetName of wb.SheetNames) {
      const sheet = wb.Sheets[sheetName];
      if (!sheet) continue;
      const jsonRows: unknown[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
      if (jsonRows.length === 0) continue;

      const stringRows = jsonRows
        .slice(0, 200)
        .map((row) => row.map((cell) => String(cell ?? '')));
      results.push({ sheetName, rows: stringRows });
    }

    return results;
  } catch (err) {
    console.warn('Errore lettura foglio di calcolo:', err);
    return [];
  }
}

export function buildPrintableA4Html(documentTitle: string, pages: ConvertedPage[]): string {
  const safeTitle = escapeHtml(documentTitle);
  return `<!DOCTYPE html>
<html lang="it">
<head>
  <meta charset="UTF-8">
  <title>${safeTitle}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 15mm 15mm 18mm 15mm;
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      color: #1e293b;
      margin: 0;
      padding: 0;
      background: #ffffff;
      font-size: 11pt;
      line-height: 1.5;
    }
    .print-page {
      page-break-after: always;
      break-after: page;
      position: relative;
      min-height: 250mm;
      padding-bottom: 20mm;
    }
    .print-page:last-child {
      page-break-after: avoid;
      break-after: avoid;
    }
    .page-header {
      border-bottom: 2px solid #e2e8f0;
      padding-bottom: 8px;
      margin-bottom: 18px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .page-header h1 {
      margin: 0;
      font-size: 14pt;
      font-weight: 700;
      color: #0f172a;
    }
    .page-header .doc-badge {
      font-size: 8pt;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: #64748b;
      background: #f1f5f9;
      padding: 3px 8px;
      border-radius: 4px;
    }
    .page-content p {
      margin: 0 0 10px 0;
      color: #334155;
    }
    .page-content ul, .page-content ol {
      margin: 8px 0 14px 20px;
      padding: 0;
    }
    .page-content li {
      margin-bottom: 6px;
      color: #334155;
    }
    .page-content h2 {
      font-size: 13pt;
      font-weight: 700;
      color: #1e293b;
      margin: 18px 0 8px 0;
    }
    .page-content h3 {
      font-size: 11pt;
      font-weight: 600;
      color: #334155;
      margin: 14px 0 6px 0;
    }
    table.ai-table {
      width: 100%;
      border-collapse: collapse;
      margin: 14px 0;
      font-size: 9.5pt;
    }
    table.ai-table th {
      background-color: #0f172a;
      color: #ffffff;
      font-weight: 600;
      text-align: left;
      padding: 8px 10px;
      border: 1px solid #1e293b;
    }
    table.ai-table td {
      padding: 7px 10px;
      border: 1px solid #cbd5e1;
      color: #334155;
    }
    table.ai-table tr:nth-child(even) td {
      background-color: #f8fafc;
    }
    strong, b { font-weight: 700; color: #0f172a; }
    em, i { font-style: italic; }
    pre {
      background-color: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 12px;
      white-space: pre-wrap;
      word-break: break-word;
      font-size: 8.5pt;
      line-height: 1.4;
    }
    .page-footer {
      position: absolute;
      bottom: 0;
      left: 0;
      right: 0;
      border-top: 1px solid #e2e8f0;
      padding-top: 6px;
      display: flex;
      justify-content: space-between;
      font-size: 8pt;
      color: #94a3b8;
    }
    @media screen {
      body {
        background: #0f172a;
        padding: 30px 10px;
      }
      .print-page {
        max-width: 210mm;
        margin: 0 auto 30px auto;
        background: #ffffff;
        padding: 20mm;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
        border-radius: 6px;
      }
    }
  </style>
</head>
<body>
  ${pages
    .map(
      (p, idx) => `
    <section class="print-page">
      <div class="page-header">
        <h1>${escapeHtml(p.title || `Pagina ${idx + 1}`)}</h1>
        <span class="doc-badge">AontasPDF Locale</span>
      </div>
      <div class="page-content">
        ${p.html}
      </div>
      <div class="page-footer">
        <span>Documento: ${safeTitle}</span>
        <span>Pagina ${idx + 1} di ${pages.length}</span>
      </div>
    </section>
  `
    )
    .join('\n')}
</body>
</html>`;
}

/**
 * Converts a local file entirely offline in-browser into A4 printable preview pages.
 * Zero network requests, zero external APIs.
 */
export async function convertFileToLocalPreview(file: File): Promise<LocalConversionResult> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (ext === 'doc' || ext === 'ppt') {
    throw new Error(
      `Il formato legacy .${ext.toUpperCase()} non è supportato. Salva il file come .${
        ext === 'doc' ? 'DOCX' : 'PPTX'
      } e riprova.`
    );
  }
  const baseTitle = file.name.replace(/\.[^/.]+$/, '');
  const arrayBuffer = await file.arrayBuffer();

  let pages: ConvertedPage[] = [];

  if (ext === 'pptx' || ext === 'odp') {
    const slides = await extractPptxContent(arrayBuffer);
    if (slides.length === 0) {
      pages.push({
        pageNumber: 1,
        title: baseTitle,
        html: `<div class="page-content"><h2>${escapeHtml(baseTitle)}</h2><p>Presentazione PowerPoint elaborata localmente.</p></div>`,
        summary: 'Presentazione',
      });
    } else {
      pages = slides.map((s) => {
        let html = `<h2>${escapeHtml(s.title)}</h2>`;
        if (s.texts.length > 0) {
          html += `<ul>${s.texts.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul>`;
        }
        if (s.tables.length > 0) {
          for (const tbl of s.tables) {
            html += `<table class="ai-table"><tbody>${tbl
              .map((row) => `<tr>${row.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`)
              .join('')}</tbody></table>`;
          }
        }
        return {
          pageNumber: s.slideIndex,
          title: s.title,
          html: `<div class="page-content">${html}</div>`,
          summary: `Diapositiva ${s.slideIndex}`,
        };
      });
    }
  } else if (ext === 'docx' || ext === 'odt') {
    const rawDocHtml = await extractDocxContent(arrayBuffer);
    const docHtml = sanitizeHtmlOffline(rawDocHtml);
    pages.push({
      pageNumber: 1,
      title: baseTitle,
      html: `<div class="page-content">${
        docHtml || `<p>Documento ${escapeHtml(file.name)} elaborato localmente.</p>`
      }</div>`,
      summary: 'Documento elaborato localmente',
    });
  } else if (['xlsx', 'xls', 'csv', 'tsv', 'ods'].includes(ext)) {
    const sheets = extractSpreadsheetContent(arrayBuffer);
    if (sheets.length === 0) {
      pages.push({
        pageNumber: 1,
        title: baseTitle,
        html: `<div class="page-content"><p>Foglio di calcolo vuoto o non leggibile.</p></div>`,
        summary: 'Foglio di calcolo',
      });
    } else {
      pages = sheets.map((sh, idx) => {
        let tableHtml = `<table class="ai-table">`;
        if (sh.rows.length > 0) {
          tableHtml += `<thead><tr>${sh.rows[0]
            .map((h) => `<th>${escapeHtml(h)}</th>`)
            .join('')}</tr></thead>`;
          tableHtml += `<tbody>`;
          for (let r = 1; r < sh.rows.length; r++) {
            tableHtml += `<tr>${sh.rows[r]
              .map((c) => `<td>${escapeHtml(c)}</td>`)
              .join('')}</tr>`;
          }
          tableHtml += `</tbody>`;
        }
        tableHtml += `</table>`;
        return {
          pageNumber: idx + 1,
          title: `Foglio: ${sh.sheetName}`,
          html: `<div class="page-content"><h2>${escapeHtml(sh.sheetName)}</h2>${tableHtml}</div>`,
          summary: `Foglio ${sh.sheetName}`,
        };
      });
    }
  } else if (ext === 'pdf') {
    const pdf = await loadPDFDocument(arrayBuffer);
    const extracted = await extractTextFromPDF(pdf);
    pages = extracted.map((item) => ({
      pageNumber: item.page,
      title: `${baseTitle} - Pagina ${item.page}`,
      html: `<div class="page-content"><pre>${escapeHtml(
        item.text || '(Nessun testo estraibile in questa pagina)'
      )}</pre></div>`,
      summary: `Pagina ${item.page} di ${extracted.length}`,
    }));
  } else if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    pages.push({
      pageNumber: 1,
      title: baseTitle,
      html: `<div class="page-content" style="text-align:center;"><img src="${dataUrl}" alt="${escapeHtml(
        file.name
      )}" style="max-width:100%;height:auto;" /></div>`,
      summary: 'Immagine locale',
    });
  } else {
    const text = await file.text();
    pages.push({
      pageNumber: 1,
      title: baseTitle,
      html: `<div class="page-content"><pre>${escapeHtml(text.slice(0, 50000))}</pre></div>`,
      summary: 'File testuale locale',
    });
  }

  const printableHtml = buildPrintableA4Html(baseTitle, pages);

  return {
    documentTitle: baseTitle,
    totalPages: pages.length,
    pages,
    printableHtml,
  };
}

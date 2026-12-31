import { PDFDocument, PDFName } from 'pdf-lib';
import { encryptPDF, type EncryptPDFOptions } from '@pdfsmaller/pdf-encrypt';

const REMOTE_URL_PATTERN = /^(?:https?:|ftp:|ws:|wss:|\/\/)/i;
const CSS_REMOTE_URL_PATTERN = /url\(\s*(['"]?)\s*(?:https?:|ftp:|ws:|wss:|\/\/)[^)]*\1\s*\)/gi;

/**
 * Strips all document metadata (Info dictionary + XMP Metadata stream) from a PDFDocument.
 */
export function stripPdfMetadata(pdfDoc: PDFDocument): void {
  try {
    pdfDoc.setTitle('');
    pdfDoc.setAuthor('');
    pdfDoc.setSubject('');
    pdfDoc.setKeywords([]);
    pdfDoc.setCreator('');
    pdfDoc.setProducer('');
  } catch {
    // ignore setter errors
  }

  try {
    pdfDoc.catalog.delete(PDFName.of('Metadata'));
  } catch {
    // ignore
  }

  try {
    const infoRef = pdfDoc.context.trailerInfo.Info;
    if (infoRef) {
      delete pdfDoc.context.trailerInfo.Info;
    }
  } catch {
    // ignore
  }
}

/**
 * Encrypts PDF bytes locally using AES-256 encryption.
 */
export async function encryptPdfBytes(
  pdfBytes: Uint8Array,
  userPassword: string,
  ownerPassword?: string,
  permissions?: Pick<EncryptPDFOptions, 'allowPrinting' | 'allowCopying' | 'allowModifying'>
): Promise<Uint8Array> {
  const trimmedUser = userPassword.trim();
  if (!trimmedUser) {
    throw new Error('Password di protezione non valida o vuota.');
  }
  const effectiveOwner = (ownerPassword && ownerPassword.trim()) || trimmedUser;
  return await encryptPDF(pdfBytes, trimmedUser, {
    ownerPassword: effectiveOwner,
    algorithm: 'AES-256',
    allowPrinting: permissions?.allowPrinting ?? true,
    allowCopying: permissions?.allowCopying ?? true,
    allowModifying: permissions?.allowModifying ?? false,
  });
}

/**
 * Sanitizes HTML content and blocks any remote URLs, scripts, event handlers, or active embeds.
 */
export function sanitizeHtmlOffline(rawHtml: string): string {
  if (!rawHtml) return '';

  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');

  const forbiddenTags = [
    'script',
    'iframe',
    'object',
    'embed',
    'applet',
    'form',
    'link',
    'meta',
    'base',
    'noscript',
    'frame',
    'frameset',
    'audio',
    'video',
    'source',
    'track',
  ];

  for (const tag of forbiddenTags) {
    const nodes = Array.from(doc.querySelectorAll(tag));
    for (const n of nodes) n.remove();
  }

  // Strip @import and remote url() inside <style> tags
  const styleNodes = Array.from(doc.querySelectorAll('style'));
  for (const st of styleNodes) {
    let css = st.textContent || '';
    css = css.replace(/@import\b[^;]*;?/gi, '');
    css = css.replace(CSS_REMOTE_URL_PATTERN, 'none');
    st.textContent = css;
  }

  const allElements = Array.from(doc.body.querySelectorAll('*'));
  for (const el of allElements) {
    const attrs = Array.from(el.attributes);
    for (const attr of attrs) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim();

      // Remove event handlers and dangerous attributes
      if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') {
        el.removeAttribute(attr.name);
        continue;
      }

      // Block javascript:, vbscript:, and remote URLs in URL attributes
      if (
        ['src', 'href', 'xlink:href', 'poster', 'action', 'data', 'background'].includes(name)
      ) {
        if (
          /^javascript:/i.test(val) ||
          /^vbscript:/i.test(val) ||
          REMOTE_URL_PATTERN.test(val)
        ) {
          if (name === 'href') {
            el.removeAttribute(attr.name);
          } else {
            el.removeAttribute(attr.name);
          }
        }
      }

      if (name === 'srcset') {
        el.removeAttribute(attr.name);
      }

      if (name === 'style') {
        const cleanedStyle = val
          .replace(/@import\b[^;]*;?/gi, '')
          .replace(CSS_REMOTE_URL_PATTERN, 'none');
        el.setAttribute('style', cleanedStyle);
      }
    }
  }

  return doc.body.innerHTML;
}

/**
 * Sanitizes an SVG file string before rendering so no scripts or external references exist.
 */
export function sanitizeSvgOffline(svgText: string): string {
  if (!svgText) return '';
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() === 'parsererror') {
    return svgText;
  }

  for (const tag of ['script', 'foreignObject']) {
    const nodes = Array.from(doc.querySelectorAll(tag));
    for (const n of nodes) n.remove();
  }

  const all = Array.from(doc.querySelectorAll('*'));
  for (const el of all) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
      } else if (
        ['href', 'xlink:href', 'src'].includes(name) &&
        (REMOTE_URL_PATTERN.test(val) || /^javascript:/i.test(val))
      ) {
        el.removeAttribute(attr.name);
      } else if (name === 'style') {
        el.setAttribute(
          'style',
          val.replace(/@import\b[^;]*;?/gi, '').replace(CSS_REMOTE_URL_PATTERN, 'none')
        );
      }
    }
  }

  return new XMLSerializer().serializeToString(doc);
}

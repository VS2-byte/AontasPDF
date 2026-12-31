import React, { useState } from 'react';
import { Scale, X, ShieldCheck } from 'lucide-react';

interface ThirdPartyLicensesModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const LICENSES: { name: string; license: string; notes: string }[] = [
  { name: 'React & React DOM', license: 'MIT', notes: 'Interfaccia utente e rendering componenti' },
  { name: 'PDF.js (pdfjs-dist)', license: 'Apache-2.0', notes: 'Rendering PDF, cMap, font standard e moduli WASM (OpenJPEG, JBIG2, QCMS)' },
  { name: 'pdf-lib', license: 'MIT', notes: 'Creazione, unione, divisione e modifica PDF in locale' },
  { name: '@pdfsmaller/pdf-encrypt', license: 'MIT', notes: 'Crittografia PDF AES-256 e gestione permessi in locale' },
  { name: 'Tesseract.js & tesseract.js-core', license: 'Apache-2.0', notes: 'Motore OCR WASM locale offline' },
  { name: '@tesseract.js-data (ita, eng)', license: 'MIT / Apache-2.0', notes: 'Modelli linguistici OCR locali Italiano e Inglese' },
  { name: 'JSZip', license: 'MIT (dual MIT / GPL-3.0-or-later)', notes: 'Lettura archivi DOCX/PPTX/ODT/ODP e creazione ZIP' },
  { name: 'Mammoth', license: 'BSD-2-Clause', notes: 'Conversione locale documenti Word (.docx)' },
  { name: 'SheetJS (xlsx)', license: 'Apache-2.0', notes: 'Lettura fogli di calcolo (.xlsx, .xls, .csv, .ods)' },
  { name: 'Lucide React', license: 'ISC', notes: 'Icone vettoriali interfaccia utente' },
  { name: 'Canvas Confetti', license: 'ISC', notes: 'Feedback visivo locale operazioni completate' },
  { name: 'Electron', license: 'MIT', notes: 'Runtime desktop Windows x64' },
];

export const ThirdPartyLicensesModal: React.FC<ThirdPartyLicensesModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [tab, setTab] = useState<'privacy' | 'licenses'>('privacy');

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'var(--overlay-bg)' }}
    >
      <div className="w-full max-w-2xl rounded-lg bg-[var(--bg-panel)] border border-[var(--border-strong)] text-[var(--text-primary)] max-h-[86vh] flex flex-col overflow-hidden">
        {/* Intestazione */}
        <div className="h-13 px-5 border-b border-[var(--border)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <Scale className="w-4 h-4 text-[var(--accent)]" />
            <h3 className="font-bold text-sm">Privacy, Licenze Open Source &amp; Crediti</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-[6px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] transition cursor-pointer"
            aria-label="Chiudi"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Schede */}
        <div className="px-5 border-b border-[var(--border)] flex items-center gap-4 text-xs font-semibold shrink-0">
          <button
            type="button"
            onClick={() => setTab('privacy')}
            className={`py-2.5 border-b-2 transition cursor-pointer ${
              tab === 'privacy'
                ? 'border-[var(--accent)] text-[var(--accent)]'
                : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            Informativa Privacy
          </button>
          <button
            type="button"
            onClick={() => setTab('licenses')}
            className={`py-2.5 border-b-2 transition cursor-pointer ${
              tab === 'licenses'
                ? 'border-[var(--accent)] text-[var(--accent)]'
                : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            Licenze di Terze Parti ({LICENSES.length})
          </button>
        </div>

        {/* Contenuto */}
        <div className="p-5 overflow-y-auto flex-1 space-y-3 text-xs leading-relaxed">
          {tab === 'privacy' ? (
            <div className="space-y-3 text-[var(--text-secondary)]">
              <div className="p-3 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] text-[var(--text-primary)] flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">Architettura 100% locale e offline</div>
                  <div className="text-[var(--text-secondary)] mt-0.5">
                    Nessun documento, nome di file, immagine, testo OCR o metadato lascia mai il tuo computer.
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <h4 className="font-semibold text-[var(--text-primary)]">1. Assenza di rete e telemetria</h4>
                <p>
                  AontasPDF blocca tutte le richieste di rete esterne tramite Content Security Policy e filtro di sessione Electron. Non usa servizi cloud, AI remota, analytics, pubblicità, account o invio automatico di crash report. Anche worker PDF.js, font, cMap e modelli OCR Tesseract (Italiano e Inglese) sono inclusi localmente.
                </p>
              </div>

              <div className="space-y-1.5">
                <h4 className="font-semibold text-[var(--text-primary)]">2. File originali e memoria temporanea</h4>
                <p>
                  I file sorgente non vengono mai modificati. Le elaborazioni (unione, conversione, scansione prospettica, OCR, modifiche) avvengono in memoria RAM; la capienza massima dei lotti dipende dalla memoria disponibile sul PC. Nel <code>localStorage</code> viene salvata unicamente la preferenza del tema grafico (<code>aontas_theme</code>).
                </p>
              </div>

              <div className="space-y-1.5">
                <h4 className="font-semibold text-[var(--text-primary)]">3. Rimozione metadati, oscuramento e cifratura</h4>
                <p>
                  La rimozione dei metadati PDF ed EXIF/GPS è attiva per impostazione predefinita. L&apos;oscuramento nel Lettore fonde irreversibilmente le censure nei pixel della pagina rasterizzata. La protezione con password applica cifratura locale standard AES-256.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {LICENSES.map((item) => (
                <div
                  key={item.name}
                  className="p-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-semibold text-xs text-[var(--text-primary)]">{item.name}</div>
                    <div className="text-[11.5px] text-[var(--text-secondary)]">{item.notes}</div>
                  </div>
                  <span className="self-start sm:self-center text-[11px] font-mono font-semibold px-2 py-0.5 rounded bg-[var(--bg-panel)] border border-[var(--border-strong)] text-[var(--accent-text)] shrink-0">
                    {item.license}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer con Crediti */}
        <div className="px-5 py-3 border-t border-[var(--border)] bg-[var(--bg-surface)] flex items-center justify-between shrink-0">
          <div className="text-[11px] text-[var(--text-muted)]">
            Crediti: <span className="font-medium text-[var(--text-secondary)]">VS2-byte &amp; G.P</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs ui-btn-secondary cursor-pointer"
          >
            Chiudi
          </button>
        </div>
      </div>
    </div>
  );
};

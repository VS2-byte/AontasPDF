import React, { useState, useRef } from 'react';
import {
  UploadCloud,
  FileText,
  Printer,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
  Loader2,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import confetti from 'canvas-confetti';
import { convertFileToLocalPreview, type LocalConversionResult } from '../utils/localDocumentPreview';
import { sanitizeHtmlOffline } from '../utils/privacySanitizer';

interface AIStudioPreviewProps {
  onOpenInReader?: (file: File, name: string) => void;
}

export const AIStudioPreview: React.FC<AIStudioPreviewProps> = ({ onOpenInReader }) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [conversionResult, setConversionResult] = useState<LocalConversionResult | null>(null);
  const [currentPageIndex, setCurrentPageIndex] = useState<number>(0);
  const [zoomScale, setZoomScale] = useState<number>(1.0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [processStep, setProcessStep] = useState<string>('');

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileSelect = (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    if (ext === 'doc' || ext === 'ppt') {
      setSelectedFile(null);
      setConversionResult(null);
      setErrorMessage(
        `Il formato legacy .${ext.toUpperCase()} non è supportato. Salva il file come .${
          ext === 'doc' ? 'DOCX' : 'PPTX'
        } e riprova.`
      );
      return;
    }
    setSelectedFile(file);
    setConversionResult(null);
    setErrorMessage(null);
    setCurrentPageIndex(0);
  };

  const handleProcessLocally = async () => {
    if (!selectedFile) return;

    try {
      setIsProcessing(true);
      setErrorMessage(null);
      setProcessStep('Lettura del documento in memoria locale...');

      const data = await convertFileToLocalPreview(selectedFile);

      setProcessStep('Generazione anteprima tipografica A4...');
      if (!data.pages || data.pages.length === 0) {
        throw new Error('Nessuna pagina estratta dal documento.');
      }

      setConversionResult(data);
      setCurrentPageIndex(0);

      try {
        confetti({
          particleCount: 45,
          spread: 55,
          origin: { y: 0.75 },
          colors: ['#E11D48', '#BE123C', '#94A3B8'],
        });
      } catch {
        // ignore
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'Errore durante la generazione locale dell’anteprima.');
    } finally {
      setIsProcessing(false);
      setProcessStep('');
    }
  };

  const handlePrintDocument = () => {
    if (!conversionResult) return;

    const printFrame = document.createElement('iframe');
    printFrame.style.position = 'fixed';
    printFrame.style.right = '0';
    printFrame.style.bottom = '0';
    printFrame.style.width = '0';
    printFrame.style.height = '0';
    printFrame.style.border = 'none';
    document.body.appendChild(printFrame);

    const doc = printFrame.contentWindow?.document;
    if (doc) {
      doc.open();
      doc.write(conversionResult.printableHtml);
      doc.close();

      setTimeout(() => {
        printFrame.contentWindow?.focus();
        printFrame.contentWindow?.print();
        setTimeout(() => {
          document.body.removeChild(printFrame);
        }, 2000);
      }, 500);
    }
  };

  const handleSendToReader = async () => {
    if (!conversionResult || !onOpenInReader) return;

    try {
      const blob = new Blob([conversionResult.printableHtml], { type: 'text/html' });
      const htmlFile = new File([blob], `${conversionResult.documentTitle}.html`, {
        type: 'text/html',
      });
      onOpenInReader(htmlFile, `${conversionResult.documentTitle}.pdf`);
    } catch (err) {
      console.error('Errore nel passaggio al lettore:', err);
    }
  };

  return (
    <div className="flex-1 min-h-0 w-full flex flex-col overflow-hidden">
      <input
        ref={fileInputRef}
        type="file"
        accept=".docx,.pptx,.odp,.xlsx,.xls,.pdf,.txt,.md,.csv,.odt"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files[0]) {
            handleFileSelect(e.target.files[0]);
            e.target.value = '';
          }
        }}
      />

      {/* Intestazione immediata */}
      <header className="h-[52px] px-4 bg-[var(--bg-panel)] border-b border-[var(--border)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h1 className="text-[15px] font-bold text-[var(--text-primary)] whitespace-nowrap">
            Anteprima &amp; Stampa A4
          </h1>
          <span className="text-xs text-[var(--text-secondary)] truncate">
            {conversionResult
              ? `${conversionResult.documentTitle} · ${conversionResult.totalPages} pagine A4`
              : 'Impaginazione tipografica A4 per Word, PowerPoint, Excel, ODT/ODP, PDF e testo'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {conversionResult && (
            <>
              {onOpenInReader && (
                <button
                  type="button"
                  onClick={handleSendToReader}
                  className="h-8 px-3 text-xs ui-btn-secondary inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Apri nel Lettore</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSelectedFile(null);
                  setConversionResult(null);
                }}
                className="h-8 px-3 text-xs ui-btn-secondary inline-flex items-center gap-1.5 cursor-pointer"
                title="Carica un altro documento"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Nuovo file</span>
              </button>
              <button
                type="button"
                onClick={handlePrintDocument}
                className="h-8 px-3.5 text-xs ui-btn-primary inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Stampa A4</span>
              </button>
            </>
          )}
        </div>
      </header>

      {/* Corpo principale */}
      {!conversionResult ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-6 flex items-center justify-center">
          <div className="w-full max-w-xl rounded-[8px] bg-[var(--bg-panel)] border border-[var(--border)] p-6 space-y-4">
            {errorMessage && (
              <div className="p-3 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] text-[var(--accent-text)] text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
            )}

            {!selectedFile ? (
              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                    handleFileSelect(e.dataTransfer.files[0]);
                  }
                }}
                className="border border-dashed border-[var(--border-strong)] hover:border-[var(--accent)] rounded-[8px] p-10 text-center cursor-pointer transition flex flex-col items-center justify-center bg-[var(--bg-surface)]"
              >
                <div className="w-11 h-11 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] text-[var(--accent)] flex items-center justify-center mb-3">
                  <UploadCloud className="w-5 h-5" />
                </div>
                <h2 className="text-sm font-bold text-[var(--text-primary)] mb-1">
                  Trascina qui il documento da impaginare in A4
                </h2>
                <p className="text-xs text-[var(--text-muted)] max-w-md mb-4">
                  Supporta DOCX, ODT, PPTX, ODP, XLSX, XLS, CSV, PDF, TXT e Markdown.
                </p>
                <span className="h-8 px-3.5 text-xs ui-btn-secondary inline-flex items-center">
                  Sfoglia file dal computer
                </span>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between p-3.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)]">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] flex items-center justify-center text-[var(--accent)] shrink-0">
                      <FileText className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs sm:text-sm font-bold text-[var(--text-primary)] truncate">
                        {selectedFile.name}
                      </p>
                      <p className="text-[11.5px] text-[var(--text-muted)]">
                        {(selectedFile.size / 1024 / 1024).toFixed(2)} MB
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setSelectedFile(null)}
                    disabled={isProcessing}
                    className="h-7 px-2.5 text-xs ui-btn-secondary shrink-0 cursor-pointer"
                  >
                    Cambia file
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleProcessLocally}
                  disabled={isProcessing}
                  className="w-full h-[40px] px-4 text-[13px] ui-btn-primary flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isProcessing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{processStep || 'Generazione anteprima...'}</span>
                    </>
                  ) : (
                    <span>Genera Anteprima A4</span>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Barra miniature pagine estratte */}
          <aside className="w-[220px] lg:w-[260px] shrink-0 h-full bg-[var(--bg-panel)] border-r border-[var(--border)] flex flex-col min-h-0">
            <div className="px-3.5 py-2.5 border-b border-[var(--border)] flex items-center justify-between text-xs shrink-0">
              <span className="font-semibold text-[var(--text-secondary)]">Pagine estratte</span>
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-text)]">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {conversionResult.totalPages} A4
              </span>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-1.5">
              {conversionResult.pages.map((p, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setCurrentPageIndex(idx)}
                  className={`w-full p-2.5 rounded-[6px] border text-left transition cursor-pointer ${
                    currentPageIndex === idx
                      ? 'bg-[var(--accent-soft)] border-[var(--accent)]'
                      : 'bg-[var(--bg-surface)] border-[var(--border)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs mb-0.5">
                    <span
                      className={`font-bold ${
                        currentPageIndex === idx
                          ? 'text-[var(--accent-text)]'
                          : 'text-[var(--text-primary)]'
                      }`}
                    >
                      Pagina {idx + 1}
                    </span>
                    <span className="text-[10.5px] text-[var(--text-muted)]">A4</span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] truncate">
                    {p.title || `Sezione ${idx + 1}`}
                  </p>
                </button>
              ))}
            </div>
          </aside>

          {/* Visualizzatore foglio A4 */}
          <section className="flex-1 min-w-0 h-full flex flex-col min-h-0">
            <div className="h-10 px-4 bg-[var(--bg-panel)] border-b border-[var(--border)] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCurrentPageIndex((prev) => Math.max(0, prev - 1))}
                  disabled={currentPageIndex === 0}
                  className="w-7 h-7 ui-btn-secondary flex items-center justify-center cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="text-xs font-semibold text-[var(--text-secondary)] px-1">
                  Pagina {currentPageIndex + 1} di {conversionResult.totalPages}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setCurrentPageIndex((prev) =>
                      Math.min(conversionResult.totalPages - 1, prev + 1)
                    )
                  }
                  disabled={currentPageIndex >= conversionResult.totalPages - 1}
                  className="w-7 h-7 ui-btn-secondary flex items-center justify-center cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setZoomScale((z) => Math.max(0.55, z - 0.15))}
                  className="w-7 h-7 ui-btn-secondary flex items-center justify-center cursor-pointer"
                  title="Rimpicciolisci"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="text-xs text-[var(--text-secondary)] font-mono w-11 text-center">
                  {Math.round(zoomScale * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoomScale((z) => Math.min(1.5, z + 0.15))}
                  className="w-7 h-7 ui-btn-secondary flex items-center justify-center cursor-pointer"
                  title="Ingrandisci"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoomScale(1.0)}
                  className="h-7 px-2 text-[11px] ui-btn-secondary cursor-pointer"
                >
                  100%
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-auto bg-[var(--doc-desk)] p-4 sm:p-6 flex justify-center">
              <div
                style={{
                  transform: `scale(${zoomScale})`,
                  transformOrigin: 'top center',
                  transition: 'transform 0.12s ease-out',
                }}
                className="w-[210mm] min-h-[297mm] bg-white text-slate-900 border border-slate-300 p-[18mm] flex flex-col justify-between select-text"
              >
                <div>
                  <div className="border-b border-slate-200 pb-3 mb-5 flex justify-between items-center">
                    <h2 className="text-base font-bold text-slate-900 truncate">
                      {conversionResult.pages[currentPageIndex]?.title ||
                        `Pagina ${currentPageIndex + 1}`}
                    </h2>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-rose-700 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                      AontasPDF
                    </span>
                  </div>

                  <style>{`
                    .ai-preview-content strong, .ai-preview-content b { font-weight: 700 !important; color: #0f172a !important; }
                    .ai-preview-content em, .ai-preview-content i { font-style: italic !important; }
                    .ai-preview-content u { text-decoration: underline !important; text-underline-offset: 2px !important; }
                    .ai-preview-content mark { background-color: #fef08a !important; color: #0f172a !important; padding: 1px 4px !important; border-radius: 2px !important; }
                    .ai-preview-content h1, .ai-preview-content h2, .ai-preview-content h3, .ai-preview-content h4 { font-weight: 700 !important; color: #0f172a !important; margin-top: 1rem !important; margin-bottom: 0.5rem !important; }
                    .ai-preview-content h1 { font-size: 1.35rem !important; }
                    .ai-preview-content h2 { font-size: 1.15rem !important; }
                    .ai-preview-content h3 { font-size: 1.0rem !important; }
                    .ai-preview-content ul { list-style-type: disc !important; margin-left: 1.5rem !important; margin-bottom: 0.75rem !important; }
                    .ai-preview-content ol { list-style-type: decimal !important; margin-left: 1.5rem !important; margin-bottom: 0.75rem !important; }
                    .ai-preview-content li { margin-bottom: 0.35rem !important; color: #334155 !important; }
                    .ai-preview-content blockquote { border-left: 3px solid #e11d48 !important; background-color: #fff1f2 !important; padding: 0.5rem 1rem !important; font-style: italic !important; color: #475569 !important; margin: 0.75rem 0 !important; }
                    .ai-preview-content table.ai-table, .ai-preview-content table { width: 100% !important; border-collapse: collapse !important; margin: 1rem 0 !important; font-size: 0.8rem !important; }
                    .ai-preview-content table th { background-color: #0f172a !important; color: #ffffff !important; font-weight: 700 !important; text-align: left !important; padding: 8px 10px !important; border: 1px solid #1e293b !important; }
                    .ai-preview-content table td { padding: 7px 10px !important; border: 1px solid #cbd5e1 !important; color: #334155 !important; }
                    .ai-preview-content table tr:nth-child(even) td { background-color: #f8fafc !important; }
                    .ai-preview-content code { font-family: monospace !important; background-color: #f1f5f9 !important; padding: 2px 4px !important; border-radius: 3px !important; font-size: 0.8rem !important; border: 1px solid #e2e8f0 !important; }
                  `}</style>
                  <div
                    className="ai-preview-content font-sans text-slate-800 text-xs sm:text-sm leading-relaxed"
                    dangerouslySetInnerHTML={{
                      __html: sanitizeHtmlOffline(
                        conversionResult.pages[currentPageIndex]?.html || '<p>Nessun contenuto</p>'
                      ),
                    }}
                  />
                </div>

                <div className="border-t border-slate-200 pt-3 mt-8 flex justify-between items-center text-[10px] text-slate-400">
                  <span>Documento: {conversionResult.documentTitle}</span>
                  <span>
                    Pagina {currentPageIndex + 1} di {conversionResult.totalPages}
                  </span>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
};

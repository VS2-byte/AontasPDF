import React, { useState } from 'react';
import {
  Scissors,
  FileDown,
  RotateCw,
  Image as ImageIcon,
  FileText,
  UploadCloud,
  Loader2,
  Download,
  Trash2,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Copy,
  Check,
} from 'lucide-react';
import {
  loadPDFDocument,
  splitPDF,
  compressPDF,
  reorganizePDF,
  extractTextFromPDF,
  generatePageThumbnail,
} from '../utils/pdfModifier';
import JSZip from 'jszip';
import confetti from 'canvas-confetti';

type ActiveTool = 'split' | 'compress' | 'organize' | 'to-images' | 'extract-text' | null;

const TOOL_LABELS: Record<Exclude<ActiveTool, null>, string> = {
  split: 'Dividi PDF',
  compress: 'Comprimi PDF',
  organize: 'Organizza & Ruota',
  'to-images': 'Converti in Immagini',
  'extract-text': 'Estrai Testo',
};

export const PDFToolsHub: React.FC = () => {
  const [activeTool, setActiveTool] = useState<ActiveTool>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileBuffer, setFileBuffer] = useState<ArrayBuffer | null>(null);
  const [pdfProxy, setPdfProxy] = useState<any>(null);
  const [totalPages, setTotalPages] = useState<number>(0);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);

  const [splitRange, setSplitRange] = useState<string>('1-2, 3-4');
  const [compressionLevel, setCompressionLevel] = useState<'extreme' | 'recommended' | 'low'>('recommended');
  const [compressedBlob, setCompressedBlob] = useState<Blob | null>(null);
  const [pageCards, setPageCards] = useState<
    { originalIndex: number; pageNumber: number; rotation: number; thumb: string }[]
  >([]);
  const [extractedTexts, setExtractedTexts] = useState<{ page: number; text: string }[]>([]);
  const [copiedText, setCopiedText] = useState(false);
  const [toolError, setToolError] = useState<string | null>(null);

  const handleSelectFile = async (file: File) => {
    try {
      setIsLoading(true);
      setToolError(null);
      setSelectedFile(file);
      const buffer = await file.arrayBuffer();
      setFileBuffer(buffer);

      const doc = await loadPDFDocument(buffer);
      setPdfProxy(doc);
      setTotalPages(doc.numPages);

      setCompressedBlob(null);
      setExtractedTexts([]);

      const cards: { originalIndex: number; pageNumber: number; rotation: number; thumb: string }[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const thumb = await generatePageThumbnail(doc, i, 160);
        cards.push({
          originalIndex: i - 1,
          pageNumber: i,
          rotation: 0,
          thumb,
        });
      }
      setPageCards(cards);
    } catch (err: any) {
      setToolError(`Impossibile leggere il file PDF: ${err.message || err}`);
    } finally {
      setIsLoading(false);
    }
  };

  const resetTool = () => {
    setActiveTool(null);
    setSelectedFile(null);
    setFileBuffer(null);
    setPdfProxy(null);
    setCompressedBlob(null);
    setExtractedTexts([]);
    setToolError(null);
  };

  const handleExecuteSplit = async () => {
    if (!fileBuffer) return;
    try {
      setIsProcessing(true);
      const zip = new JSZip();

      const rangeParts = splitRange.split(',');
      const ranges = rangeParts.map((part, idx) => {
        const trimmed = part.trim();
        const pages: number[] = [];
        if (trimmed.includes('-')) {
          const [s, e] = trimmed.split('-');
          const start = Math.max(1, parseInt(s, 10));
          const end = Math.min(totalPages, parseInt(e, 10));
          for (let p = start; p <= end; p++) pages.push(p);
        } else {
          const p = parseInt(trimmed, 10);
          if (!isNaN(p)) pages.push(p);
        }
        return {
          name: `AontasPDF_Parte_${idx + 1}.pdf`,
          pageNumbers: pages,
        };
      });

      const splitResults = await splitPDF(fileBuffer, ranges);
      for (const res of splitResults) {
        zip.file(res.fileName, res.data);
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(zipBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${selectedFile?.name.replace(/\.pdf$/i, '')}_Diviso.zip`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      try {
        confetti({ particleCount: 45, spread: 55, colors: ['#E11D48', '#BE123C', '#94A3B8'] });
      } catch {
        // ignore
      }
    } catch (err: any) {
      setToolError(`Errore durante la divisione: ${err.message || err}`);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleExecuteCompress = async () => {
    if (!fileBuffer) return;
    try {
      setIsProcessing(true);
      const compressedBytes = await compressPDF(fileBuffer, compressionLevel);
      const blob = new Blob([compressedBytes as any], { type: 'application/pdf' });
      setCompressedBlob(blob);

      try {
        confetti({ particleCount: 45, spread: 55, colors: ['#E11D48', '#BE123C', '#94A3B8'] });
      } catch {
        // ignore
      }
    } catch (err: any) {
      setToolError(`Errore durante la compressione: ${err.message || err}`);
    } finally {
      setIsProcessing(false);
    }
  };

  const rotateCard = (index: number) => {
    setPageCards((prev) =>
      prev.map((c, i) => (i === index ? { ...c, rotation: (c.rotation + 90) % 360 } : c))
    );
  };

  const removeCard = (index: number) => {
    setPageCards((prev) => prev.filter((_, i) => i !== index));
  };

  const moveCard = (index: number, direction: 'left' | 'right') => {
    const target = direction === 'left' ? index - 1 : index + 1;
    if (target < 0 || target >= pageCards.length) return;
    const copy = [...pageCards];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    setPageCards(copy);
  };

  const handleSaveOrganized = async () => {
    if (!fileBuffer || pageCards.length === 0) return;
    try {
      setIsProcessing(true);
      const ops = pageCards.map((c) => ({ originalIndex: c.originalIndex, rotation: c.rotation }));
      const organizedBytes = await reorganizePDF(fileBuffer, ops);
      const blob = new Blob([organizedBytes as any], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);

      const link = document.createElement('a');
      link.href = url;
      link.download = `${selectedFile?.name.replace(/\.pdf$/i, '')}_Riorganizzato.pdf`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      try {
        confetti({ particleCount: 45, spread: 55, colors: ['#E11D48', '#BE123C', '#94A3B8'] });
      } catch {
        // ignore
      }
    } catch (err: any) {
      setToolError(`Errore durante la riorganizzazione: ${err.message || err}`);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleExportImages = async () => {
    if (!pdfProxy) return;
    try {
      setIsProcessing(true);
      const zip = new JSZip();

      for (let i = 1; i <= pdfProxy.numPages; i++) {
        const thumb = await generatePageThumbnail(pdfProxy, i, 1600);
        const base64 = thumb.split(',')[1];
        zip.file(`Pagina_${i}.jpg`, base64, { base64: true });
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(zipBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${selectedFile?.name.replace(/\.pdf$/i, '')}_Immagini.zip`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      try {
        confetti({ particleCount: 45, spread: 55, colors: ['#E11D48', '#BE123C', '#94A3B8'] });
      } catch {
        // ignore
      }
    } catch (err: any) {
      setToolError(`Errore nell'esportazione delle immagini: ${err.message || err}`);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleExtractText = async () => {
    if (!pdfProxy) return;
    try {
      setIsProcessing(true);
      const res = await extractTextFromPDF(pdfProxy);
      setExtractedTexts(res);
    } catch (err: any) {
      setToolError(`Errore nell'estrazione del testo: ${err.message || err}`);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCopyExtractedText = () => {
    const full = extractedTexts.map((t) => `--- Pagina ${t.page} ---\n${t.text}\n`).join('\n');
    navigator.clipboard.writeText(full);
    setCopiedText(true);
    setTimeout(() => setCopiedText(false), 3000);
  };

  const handleDownloadTextFile = () => {
    const full = extractedTexts.map((t) => `--- Pagina ${t.page} ---\n${t.text}\n`).join('\n');
    const blob = new Blob([full], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${selectedFile?.name.replace(/\.pdf$/i, '')}_Testo.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const TOOLS: {
    id: Exclude<ActiveTool, null>;
    title: string;
    desc: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    {
      id: 'split',
      title: 'Dividi PDF',
      desc: 'Estrai pagine singole o intervalli multipli (es. 1-5, 8-12) in file PDF separati.',
      icon: Scissors,
    },
    {
      id: 'compress',
      title: 'Comprimi PDF',
      desc: 'Riduci il peso del documento PDF mantenendo leggibilità per archiviazione o invio.',
      icon: FileDown,
    },
    {
      id: 'organize',
      title: 'Organizza & Ruota',
      desc: 'Griglia visuale di tutte le pagine: riordina, ruota di 90° o rimuovi pagine.',
      icon: RotateCw,
    },
    {
      id: 'to-images',
      title: 'Converti in Immagini',
      desc: 'Esporta ogni pagina del PDF come immagine JPG ad alta risoluzione in un archivio ZIP.',
      icon: ImageIcon,
    },
    {
      id: 'extract-text',
      title: 'Estrai Testo',
      desc: 'Estrai il testo digitale da tutte le pagine per copiarlo o scaricarlo in formato .TXT.',
      icon: FileText,
    },
  ];

  return (
    <div className="flex-1 min-h-0 w-full flex flex-col overflow-hidden">
      {/* Intestazione immediata */}
      <header className="h-[52px] px-4 bg-[var(--bg-panel)] border-b border-[var(--border)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h1 className="text-[15px] font-bold text-[var(--text-primary)] whitespace-nowrap">
            {activeTool ? TOOL_LABELS[activeTool] : 'Strumenti PDF'}
          </h1>
          <span className="text-xs text-[var(--text-secondary)] truncate">
            {activeTool && selectedFile
              ? `${selectedFile.name} · ${totalPages} pagine · ${formatSize(selectedFile.size)}`
              : 'Divisione, compressione, riorganizzazione pagine, esportazione immagini ed estrazione testo'}
          </span>
        </div>

        {activeTool && (
          <button
            type="button"
            onClick={resetTool}
            className="h-8 px-3 text-xs ui-btn-secondary shrink-0 cursor-pointer"
          >
            ← Tutti gli strumenti
          </button>
        )}
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
        {toolError && (
          <div className="p-3 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] text-[var(--accent-text)] text-xs flex items-center justify-between gap-2">
            <span>{toolError}</span>
            <button
              type="button"
              onClick={() => setToolError(null)}
              className="font-bold px-2 cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {/* Griglia strumenti */}
        {!activeTool && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5 max-w-5xl">
            {TOOLS.map(({ id, title, desc, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTool(id)}
                className="p-4 rounded-[8px] bg-[var(--bg-panel)] border border-[var(--border)] hover:border-[var(--accent)] transition text-left flex flex-col justify-between gap-4 cursor-pointer"
              >
                <div className="space-y-2.5">
                  <div className="w-9 h-9 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] text-[var(--accent)] flex items-center justify-center">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-[var(--text-primary)]">{title}</h3>
                    <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
                      {desc}
                    </p>
                  </div>
                </div>
                <span className="text-xs font-semibold text-[var(--accent-text)]">
                  Apri strumento →
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Strumento selezionato */}
        {activeTool && (
          <>
            {!selectedFile ? (
              <label className="max-w-xl mx-auto mt-6 border border-dashed border-[var(--border-strong)] hover:border-[var(--accent)] rounded-[8px] p-10 text-center flex flex-col items-center justify-center cursor-pointer transition bg-[var(--bg-panel)]">
                <div className="w-11 h-11 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] text-[var(--accent)] flex items-center justify-center mb-3">
                  <UploadCloud className="w-5 h-5" />
                </div>
                <span className="font-bold text-sm text-[var(--text-primary)]">
                  Seleziona il file PDF da elaborare
                </span>
                <span className="text-xs text-[var(--text-muted)] mt-1">
                  Clicca per sfogliare un documento PDF dal computer
                </span>
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      handleSelectFile(e.target.files[0]);
                      e.target.value = '';
                    }
                  }}
                />
              </label>
            ) : isLoading ? (
              <div className="p-10 rounded-[8px] bg-[var(--bg-panel)] border border-[var(--border)] flex items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
                <Loader2 className="w-4 h-4 text-[var(--accent)] animate-spin" />
                <span>Caricamento pagine PDF in corso...</span>
              </div>
            ) : (
              <div className="rounded-[8px] bg-[var(--bg-panel)] border border-[var(--border)] p-5 space-y-5">
                <div className="flex items-center justify-between p-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)]">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileText className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    <div className="min-w-0">
                      <div className="font-semibold text-xs sm:text-sm text-[var(--text-primary)] truncate">
                        {selectedFile.name}
                      </div>
                      <div className="text-[11.5px] text-[var(--text-muted)]">
                        {formatSize(selectedFile.size)} · {totalPages} pagine
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedFile(null)}
                    className="h-7 px-2.5 text-xs ui-btn-secondary shrink-0 cursor-pointer"
                  >
                    Cambia file
                  </button>
                </div>

                {activeTool === 'split' && (
                  <div className="space-y-3.5 max-w-md">
                    <div>
                      <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1">
                        Intervalli da estrarre (separati da virgola)
                      </label>
                      <input
                        type="text"
                        value={splitRange}
                        onChange={(e) => setSplitRange(e.target.value)}
                        placeholder="es. 1-2, 3-5, 6"
                        className="w-full h-9 px-3 text-xs ui-input font-mono"
                      />
                      <span className="text-[11px] text-[var(--text-muted)] block mt-1">
                        Genera un archivio ZIP con un file PDF per ciascun intervallo indicato.
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={handleExecuteSplit}
                      disabled={isProcessing}
                      className="h-9 px-4 text-xs ui-btn-primary inline-flex items-center gap-2 cursor-pointer"
                    >
                      {isProcessing ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Scissors className="w-3.5 h-3.5" />
                      )}
                      <span>Dividi &amp; Scarica ZIP</span>
                    </button>
                  </div>
                )}

                {activeTool === 'compress' && (
                  <div className="space-y-4 max-w-md">
                    <div className="space-y-2">
                      <label className="text-xs font-semibold text-[var(--text-secondary)] block">
                        Livello di compressione
                      </label>
                      {[
                        {
                          id: 'extreme',
                          label: 'Alta compressione (~60-70%)',
                          desc: 'Dimensioni minime per allegati con limiti severi',
                        },
                        {
                          id: 'recommended',
                          label: 'Consigliata (~40-50%)',
                          desc: 'Equilibrio tra nitidezza e riduzione peso',
                        },
                        {
                          id: 'low',
                          label: 'Leggera (~20-30%)',
                          desc: 'Alta fedeltà visiva con ottimizzazione struttura',
                        },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setCompressionLevel(opt.id as any)}
                          className={`w-full p-3 rounded-[6px] border text-left transition cursor-pointer ${
                            compressionLevel === opt.id
                              ? 'bg-[var(--accent-soft)] border-[var(--accent)]'
                              : 'bg-[var(--bg-surface)] border-[var(--border)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          <div
                            className={`font-semibold text-xs ${
                              compressionLevel === opt.id
                                ? 'text-[var(--accent-text)]'
                                : 'text-[var(--text-primary)]'
                            }`}
                          >
                            {opt.label}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                            {opt.desc}
                          </div>
                        </button>
                      ))}
                    </div>

                    {!compressedBlob ? (
                      <button
                        type="button"
                        onClick={handleExecuteCompress}
                        disabled={isProcessing}
                        className="w-full h-9 px-4 text-xs ui-btn-primary flex items-center justify-center gap-2 cursor-pointer"
                      >
                        {isProcessing ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FileDown className="w-3.5 h-3.5" />
                        )}
                        <span>Avvia Compressione</span>
                      </button>
                    ) : (
                      <div className="p-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-strong)] space-y-2.5">
                        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                          <CheckCircle2 className="w-4 h-4 text-[var(--accent)]" />
                          <span>
                            PDF compresso: {formatSize(compressedBlob.size)} (da{' '}
                            {formatSize(selectedFile.size)})
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const url = URL.createObjectURL(compressedBlob);
                            const link = document.createElement('a');
                            link.href = url;
                            link.download = `${selectedFile.name.replace(
                              /\.pdf$/i,
                              ''
                            )}_Compresso.pdf`;
                            document.body.appendChild(link);
                            link.click();
                            document.body.removeChild(link);
                            URL.revokeObjectURL(url);
                          }}
                          className="w-full h-9 px-4 text-xs ui-btn-primary flex items-center justify-center gap-2 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Scarica PDF Compresso</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {activeTool === 'organize' && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-[var(--text-secondary)]">
                        Riordina con le frecce, ruota di 90° o rimuovi pagine prima del salvataggio.
                      </span>
                      <button
                        type="button"
                        onClick={handleSaveOrganized}
                        disabled={isProcessing || pageCards.length === 0}
                        className="h-9 px-4 text-xs ui-btn-primary inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {isProcessing ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        <span>Salva PDF Riorganizzato ({pageCards.length} pag.)</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
                      {pageCards.map((card, idx) => (
                        <div
                          key={idx}
                          className="p-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] text-center space-y-2"
                        >
                          <div className="aspect-[1/1.4] bg-white border border-[var(--border)] overflow-hidden flex items-center justify-center">
                            <img
                              src={card.thumb}
                              alt=""
                              className="w-full h-full object-cover transition-transform"
                              style={{ transform: `rotate(${card.rotation}deg)` }}
                            />
                          </div>

                          <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                            Pag. {card.pageNumber}
                            {card.rotation !== 0 && (
                              <span className="text-[var(--accent-text)] ml-1">
                                ({card.rotation}°)
                              </span>
                            )}
                          </div>

                          <div className="flex items-center justify-center gap-1 pt-1 border-t border-[var(--border)]">
                            <button
                              type="button"
                              onClick={() => moveCard(idx, 'left')}
                              disabled={idx === 0}
                              className="w-6 h-6 ui-btn-secondary flex items-center justify-center cursor-pointer"
                              title="Sposta indietro"
                            >
                              <ArrowLeft className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => rotateCard(idx)}
                              className="w-6 h-6 ui-btn-secondary flex items-center justify-center cursor-pointer"
                              title="Ruota di 90°"
                            >
                              <RotateCw className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveCard(idx, 'right')}
                              disabled={idx === pageCards.length - 1}
                              className="w-6 h-6 ui-btn-secondary flex items-center justify-center cursor-pointer"
                              title="Sposta avanti"
                            >
                              <ArrowRight className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeCard(idx)}
                              className="w-6 h-6 ui-btn-secondary hover:text-[var(--accent)] flex items-center justify-center cursor-pointer"
                              title="Elimina pagina"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activeTool === 'to-images' && (
                  <div className="space-y-3.5 max-w-md">
                    <p className="text-xs text-[var(--text-secondary)]">
                      Esporta tutte le {totalPages} pagine del documento come immagini JPG ad alta definizione raccolte in un archivio ZIP.
                    </p>
                    <button
                      type="button"
                      onClick={handleExportImages}
                      disabled={isProcessing}
                      className="h-9 px-4 text-xs ui-btn-primary inline-flex items-center gap-2 cursor-pointer"
                    >
                      {isProcessing ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ImageIcon className="w-3.5 h-3.5" />
                      )}
                      <span>Esporta Immagini &amp; Scarica ZIP</span>
                    </button>
                  </div>
                )}

                {activeTool === 'extract-text' && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleExtractText}
                        disabled={isProcessing}
                        className="h-9 px-4 text-xs ui-btn-primary inline-flex items-center gap-2 cursor-pointer"
                      >
                        {isProcessing ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FileText className="w-3.5 h-3.5" />
                        )}
                        <span>Estrai Testo</span>
                      </button>
                      {extractedTexts.length > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={handleCopyExtractedText}
                            className="h-9 px-3.5 text-xs ui-btn-secondary inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            {copiedText ? (
                              <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            <span>{copiedText ? 'Copiato' : 'Copia tutto'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleDownloadTextFile}
                            className="h-9 px-3.5 text-xs ui-btn-secondary inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Scarica .TXT</span>
                          </button>
                        </>
                      )}
                    </div>

                    {extractedTexts.length > 0 && (
                      <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                        {extractedTexts.map((item) => (
                          <div
                            key={item.page}
                            className="p-3.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] space-y-1"
                          >
                            <span className="text-[11px] font-bold text-[var(--accent-text)] uppercase">
                              Pagina {item.page}
                            </span>
                            <p className="text-xs text-[var(--text-primary)] font-mono whitespace-pre-wrap leading-relaxed">
                              {item.text || '(Nessun testo digitale in questa pagina)'}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

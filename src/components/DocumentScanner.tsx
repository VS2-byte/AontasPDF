import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  ScanLine,
  RotateCw,
  Check,
  Trash2,
  FileText,
  Download,
  BookOpen,
  Crop,
  Sliders,
  ArrowLeft,
  ArrowRight,
  Maximize2,
  Loader2,
  AlertTriangle,
  Languages,
  X,
  StopCircle,
  Columns2,
  Lock,
} from 'lucide-react';
import {
  FULL_FRAME_CORNERS,
  cloneCorners,
  clearUnusedPdfBuffers,
  detectDocumentCorners,
  isAbortError,
  isFullFrameCorners,
  processScannedPageToBlob,
  rasterizePreservedDigitalPage,
  revokeScannedPageUrls,
  runLocalOcrOnPages,
  scanBatchFiles,
  scannedPagesToPdf,
  yieldToMain,
  type OcrLangType,
  type Point2D,
  type ScanFilterType,
  type ScannedPage,
} from '../utils/scannerEngine';
import { encryptPdfBytes } from '../utils/privacySanitizer';

interface DocumentScannerProps {
  onOpenInReader?: (file: File, name: string) => void;
}

const FILTER_OPTIONS: { id: ScanFilterType; label: string; desc: string }[] = [
  { id: 'magic', label: 'Colore Magico', desc: 'Sfondo bianco nitido' },
  { id: 'bw', label: 'B&N', desc: 'Testo ad alto contrasto' },
  { id: 'grayscale', label: 'Scala di grigi', desc: 'Sfumature uniformi' },
  { id: 'original', label: 'Originale', desc: 'Nessun filtro colore' },
];

const FILTER_SHORT_LABEL: Record<ScanFilterType, string> = {
  magic: 'Colore Magico',
  bw: 'B&N',
  grayscale: 'Scala di grigi',
  original: 'Originale',
};

const OCR_LANG_OPTIONS: { id: OcrLangType; label: string }[] = [
  { id: 'ita+eng', label: 'Italiano + Inglese' },
  { id: 'ita', label: 'Solo Italiano' },
  { id: 'eng', label: 'Solo Inglese' },
];

const PAGES_PER_VIEW = 24;

export const DocumentScanner: React.FC<DocumentScannerProps> = ({ onOpenInReader }) => {
  const [pages, setPages] = useState<ScannedPage[]>([]);
  const pagesRef = useRef<ScannedPage[]>([]);
  pagesRef.current = pages;

  // Impostazioni di scansione
  const [defaultFilter, setDefaultFilter] = useState<ScanFilterType>('magic');
  const [autoCrop, setAutoCrop] = useState<boolean>(true);
  const [pageFormat, setPageFormat] = useState<'a4' | 'fit'>('a4');
  const [stripMetadata, setStripMetadata] = useState<boolean>(true);
  const [outputName, setOutputName] = useState<string>(() => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `Scansione_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(
      now.getHours()
    )}${pad(now.getMinutes())}`;
  });

  // OCR locale offline
  const [ocrEnabled, setOcrEnabled] = useState<boolean>(false);
  const [ocrLang, setOcrLang] = useState<OcrLangType>('ita+eng');

  // Sicurezza opzionale AES-256
  const [securityEnabled, setSecurityEnabled] = useState<boolean>(false);
  const [userPassword, setUserPassword] = useState<string>('');
  const [allowPrinting, setAllowPrinting] = useState<boolean>(true);
  const [allowCopying, setAllowCopying] = useState<boolean>(true);

  // Scheda pannello destro
  const [rightTab, setRightTab] = useState<'filter' | 'ocr' | 'security'>('filter');

  // Filtri vista griglia e paginazione (100+ pagine senza blocchi)
  const [viewFilter, setViewFilter] = useState<'all' | 'uncertain' | 'digital'>('all');
  const [gridPage, setGridPage] = useState<number>(1);
  const [isDraggingFiles, setIsDraggingFiles] = useState<boolean>(false);

  // Stato avanzamento e pulsante Annulla
  const [batchTask, setBatchTask] = useState<{
    active: boolean;
    done: number;
    total: number;
    label: string;
  }>({ active: false, done: 0, total: 0, label: '' });
  const abortControllerRef = useRef<AbortController | null>(null);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Modale Prima / Dopo e regolazione manuale 4 angoli
  const [editingPage, setEditingPage] = useState<ScannedPage | null>(null);
  const [inspectorTab, setInspectorTab] = useState<'compare' | 'crop' | 'ocr'>('compare');
  const [isInspectorBusy, setIsInspectorBusy] = useState<boolean>(false);
  const cropContainerRef = useRef<HTMLDivElement>(null);
  const [draggingCornerIdx, setDraggingCornerIdx] = useState<number | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      for (const p of pagesRef.current) {
        revokeScannedPageUrls(p);
      }
      clearUnusedPdfBuffers([]);
    };
  }, []);

  useEffect(() => {
    if (!statusMessage) return;
    const t = setTimeout(() => setStatusMessage(null), 4000);
    return () => clearTimeout(t);
  }, [statusMessage]);

  const uncertainCount = useMemo(
    () => pages.filter((p) => p.uncertainBorders && !p.preserveOriginalPdfPage).length,
    [pages]
  );
  const preservedDigitalCount = useMemo(
    () => pages.filter((p) => p.hasDigitalText && p.preserveOriginalPdfPage).length,
    [pages]
  );
  const croppedCount = useMemo(
    () => pages.filter((p) => p.isCropped && !p.preserveOriginalPdfPage).length,
    [pages]
  );
  const ocrDoneCount = useMemo(
    () => pages.filter((p) => typeof p.ocrText === 'string').length,
    [pages]
  );
  const scanTargetCount = useMemo(
    () => pages.filter((p) => !p.preserveOriginalPdfPage).length,
    [pages]
  );

  const filteredPages = useMemo(() => {
    if (viewFilter === 'uncertain') {
      return pages.filter((p) => p.uncertainBorders && !p.preserveOriginalPdfPage);
    }
    if (viewFilter === 'digital') {
      return pages.filter((p) => p.hasDigitalText && p.preserveOriginalPdfPage);
    }
    return pages;
  }, [pages, viewFilter]);

  const totalGridPages = Math.max(1, Math.ceil(filteredPages.length / PAGES_PER_VIEW));
  const safeGridPage = Math.min(gridPage, totalGridPages);
  const visiblePages = useMemo(() => {
    const start = (safeGridPage - 1) * PAGES_PER_VIEW;
    return filteredPages.slice(start, start + PAGES_PER_VIEW);
  }, [filteredPages, safeGridPage]);

  const handleCancelBatch = () => {
    abortControllerRef.current?.abort();
  };

  const handleIngestFiles = async (fileList: FileList | File[]) => {
    const rawFiles = Array.from(fileList);
    if (rawFiles.length === 0 || batchTask.active) return;

    const supportedFiles = rawFiles.filter((f) => {
      const ext = f.name.split('.').pop()?.toLowerCase() || '';
      return (
        ext === 'pdf' ||
        f.type === 'application/pdf' ||
        f.type.startsWith('image/') ||
        ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'svg'].includes(ext)
      );
    });

    if (supportedFiles.length === 0) {
      setErrorMessage(
        'Seleziona almeno un file PDF o un’immagine supportata (PNG, JPG, WEBP, BMP, SVG).'
      );
      return;
    }

    setErrorMessage(null);
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setBatchTask({
      active: true,
      done: 0,
      total: supportedFiles.length,
      label: 'Analisi file in corso...',
    });

    try {
      const result = await scanBatchFiles(
        supportedFiles,
        {
          defaultFilter,
          autoCrop,
          consentRasterizeDigitalPdf: false,
        },
        (done, total, status) => {
          setBatchTask({ active: true, done, total: Math.max(1, total), label: status });
        },
        controller.signal
      );

      setPages((prev) => [...prev, ...result.pages]);

      const notes: string[] = [`Aggiunte ${result.pages.length} pagine.`];
      if (result.uncertainPagesDetected > 0) {
        notes.push(`${result.uncertainPagesDetected} con bordi incerti (non ritagliate).`);
      }
      if (result.digitalPagesDetected > 0) {
        notes.push(`${result.digitalPagesDetected} con testo digitale mantenuto originale.`);
      }
      setStatusMessage(notes.join(' '));
    } catch (err: unknown) {
      if (isAbortError(err)) {
        setStatusMessage('Elaborazione annullata. Nessuna modifica applicata.');
      } else {
        setErrorMessage(
          err instanceof Error ? err.message : 'Errore durante la scansione automatica dei file.'
        );
      }
    } finally {
      abortControllerRef.current = null;
      setBatchTask({ active: false, done: 0, total: 0, label: '' });
    }
  };

  const handleConsentRasterizeDigital = async (targetPageId?: string) => {
    if (batchTask.active) return;
    const targets = pages.filter(
      (p) =>
        p.preserveOriginalPdfPage &&
        p.hasDigitalText &&
        (!targetPageId || p.id === targetPageId)
    );
    if (targets.length === 0) return;

    setErrorMessage(null);
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setBatchTask({
      active: true,
      done: 0,
      total: targets.length,
      label: 'Conversione pagine digitali in scansioni immagine...',
    });

    const convertedMap = new Map<string, ScannedPage>();
    try {
      for (let i = 0; i < targets.length; i++) {
        const p = targets[i];
        setBatchTask({
          active: true,
          done: i,
          total: targets.length,
          label: `Scansione ${p.sourceFileName} (pag. ${p.sourcePageNumber})...`,
        });
        await yieldToMain();
        const converted = await rasterizePreservedDigitalPage(
          p,
          defaultFilter,
          autoCrop,
          1900,
          controller.signal
        );
        convertedMap.set(p.id, converted);
      }

      setPages((prev) => prev.map((p) => convertedMap.get(p.id) || p));
      if (editingPage && convertedMap.has(editingPage.id)) {
        setEditingPage(convertedMap.get(editingPage.id)!);
      }
      setStatusMessage(
        `${convertedMap.size} ${
          convertedMap.size === 1 ? 'pagina convertita' : 'pagine convertite'
        } in scansione immagine.`
      );
    } catch (err: unknown) {
      for (const c of convertedMap.values()) {
        revokeScannedPageUrls(c);
      }
      if (isAbortError(err)) {
        setStatusMessage('Conversione pagine digitali annullata.');
      } else {
        setErrorMessage(
          err instanceof Error ? err.message : 'Errore durante la conversione in immagine.'
        );
      }
    } finally {
      abortControllerRef.current = null;
      setBatchTask({ active: false, done: 0, total: 0, label: '' });
    }
  };

  const handleApplyFilterToAll = async (filterToApply: ScanFilterType) => {
    setDefaultFilter(filterToApply);
    const targets = pages.filter((p) => !p.preserveOriginalPdfPage && p.filter !== filterToApply);
    if (targets.length === 0 || batchTask.active) return;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setBatchTask({
      active: true,
      done: 0,
      total: targets.length,
      label: 'Applicazione filtro a tutte le pagine...',
    });

    const updated = new Map<
      string,
      { processedBlob: Blob; processedUrl: string; thumbUrl: string; w: number; h: number }
    >();

    try {
      for (let i = 0; i < targets.length; i++) {
        const p = targets[i];
        setBatchTask({
          active: true,
          done: i,
          total: targets.length,
          label: `Filtro su pagina ${i + 1} di ${targets.length}...`,
        });
        await yieldToMain();
        const proc = await processScannedPageToBlob(
          p.originalUrl,
          p.corners,
          filterToApply,
          p.rotation,
          p.brightness,
          p.contrast,
          1900,
          controller.signal
        );
        updated.set(p.id, {
          processedBlob: proc.processedBlob,
          processedUrl: URL.createObjectURL(proc.processedBlob),
          thumbUrl: URL.createObjectURL(proc.thumbBlob),
          w: proc.width,
          h: proc.height,
        });
      }

      setPages((prev) =>
        prev.map((p) => {
          const u = updated.get(p.id);
          if (!u) return p;
          if (p.processedUrl !== p.originalUrl) URL.revokeObjectURL(p.processedUrl);
          if (p.thumbUrl !== p.originalUrl && p.thumbUrl !== p.processedUrl) {
            URL.revokeObjectURL(p.thumbUrl);
          }
          return {
            ...p,
            filter: filterToApply,
            processedBlob: u.processedBlob,
            processedUrl: u.processedUrl,
            thumbUrl: u.thumbUrl,
            processedWidth: u.w,
            processedHeight: u.h,
          };
        })
      );
      setStatusMessage(`Filtro applicato a ${updated.size} pagine.`);
    } catch (err: unknown) {
      for (const u of updated.values()) {
        URL.revokeObjectURL(u.processedUrl);
        URL.revokeObjectURL(u.thumbUrl);
      }
      if (isAbortError(err)) {
        setStatusMessage('Applicazione filtro annullata.');
      } else {
        setErrorMessage('Errore durante l’applicazione del filtro.');
      }
    } finally {
      abortControllerRef.current = null;
      setBatchTask({ active: false, done: 0, total: 0, label: '' });
    }
  };

  // Rotazione rapida di 90° direttamente dalla miniatura in griglia
  const handleQuickRotateCard = async (page: ScannedPage) => {
    if (batchTask.active) return;
    const nextRot = (page.rotation + 90) % 360;
    if (page.preserveOriginalPdfPage) {
      setPages((prev) =>
        prev.map((p) => (p.id === page.id ? { ...p, rotation: nextRot } : p))
      );
      return;
    }

    try {
      const proc = await processScannedPageToBlob(
        page.originalUrl,
        page.corners,
        page.filter,
        nextRot,
        page.brightness,
        page.contrast,
        1900
      );
      setPages((prev) =>
        prev.map((p) => {
          if (p.id !== page.id) return p;
          if (p.processedUrl !== p.originalUrl) URL.revokeObjectURL(p.processedUrl);
          if (p.thumbUrl !== p.originalUrl && p.thumbUrl !== p.processedUrl) {
            URL.revokeObjectURL(p.thumbUrl);
          }
          return {
            ...p,
            rotation: nextRot,
            processedBlob: proc.processedBlob,
            processedUrl: URL.createObjectURL(proc.processedBlob),
            thumbUrl: URL.createObjectURL(proc.thumbBlob),
            processedWidth: proc.width,
            processedHeight: proc.height,
          };
        })
      );
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Errore durante la rotazione della pagina.'
      );
    }
  };

  const handleRunBatchOcr = async () => {
    if (pages.length === 0 || batchTask.active) return;
    setErrorMessage(null);
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const scanTargets = pages.filter((p) => !p.preserveOriginalPdfPage).length;
    if (scanTargets === 0) {
      setStatusMessage('Tutte le pagine hanno già testo digitale nativo: OCR non necessario.');
      return;
    }

    setBatchTask({
      active: true,
      done: 0,
      total: scanTargets,
      label: `Avvio OCR locale (${ocrLang.toUpperCase()})...`,
    });

    try {
      const withOcr = await runLocalOcrOnPages(
        pages,
        ocrLang,
        (done, total, status) => {
          setBatchTask({ active: true, done, total: Math.max(1, total), label: status });
        },
        controller.signal
      );
      setPages(withOcr);
      setOcrEnabled(true);
      setStatusMessage(`OCR locale completato su ${scanTargets} pagine.`);
    } catch (err: unknown) {
      if (isAbortError(err)) {
        setStatusMessage('OCR annullato dall’utente.');
      } else {
        setErrorMessage(
          err instanceof Error ? err.message : 'Errore durante il riconoscimento OCR locale.'
        );
      }
    } finally {
      abortControllerRef.current = null;
      setBatchTask({ active: false, done: 0, total: 0, label: '' });
    }
  };

  const handleExportPdf = async (openInReaderAfter = false) => {
    if (pages.length === 0 || batchTask.active) return;
    setErrorMessage(null);

    if (securityEnabled && !userPassword.trim()) {
      setErrorMessage(
        'Protezione con password attiva: inserisci una password prima di esportare.'
      );
      setRightTab('security');
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      let pagesToExport = pages;
      const needsOcr =
        ocrEnabled &&
        pagesToExport.some((p) => !p.preserveOriginalPdfPage && typeof p.ocrText !== 'string');

      if (needsOcr) {
        pagesToExport = await runLocalOcrOnPages(
          pagesToExport,
          ocrLang,
          (done, total, status) => {
            setBatchTask({ active: true, done, total: Math.max(1, total), label: status });
          },
          controller.signal
        );
        setPages(pagesToExport);
      }

      setBatchTask({
        active: true,
        done: 0,
        total: pagesToExport.length,
        label: 'Generazione documento PDF...',
      });

      let pdfBytes = await scannedPagesToPdf(pagesToExport, pageFormat, {
        stripMetadata,
        embedOcrText: ocrEnabled,
        onProgress: (done, total, status) => {
          setBatchTask({ active: true, done, total: Math.max(1, total), label: status });
        },
        signal: controller.signal,
      });

      if (securityEnabled) {
        pdfBytes = await encryptPdfBytes(pdfBytes, userPassword, userPassword, {
          allowPrinting,
          allowCopying,
          allowModifying: false,
        });
      }

      const safeFileName =
        (outputName.trim() || 'Scansione_AontasPDF').replace(/\.pdf$/i, '') + '.pdf';
      const blob = new Blob([pdfBytes as BlobPart], { type: 'application/pdf' });

      if (openInReaderAfter && onOpenInReader) {
        const file = new File([blob], safeFileName, { type: 'application/pdf' });
        onOpenInReader(file, safeFileName);
        return;
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = safeFileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);

      setStatusMessage(`PDF "${safeFileName}" salvato con successo!`);
    } catch (err: unknown) {
      if (isAbortError(err)) {
        setStatusMessage('Esportazione PDF annullata.');
      } else {
        setErrorMessage(
          err instanceof Error ? err.message : 'Errore durante l’esportazione del PDF.'
        );
      }
    } finally {
      abortControllerRef.current = null;
      setBatchTask({ active: false, done: 0, total: 0, label: '' });
    }
  };

  const updateInspectorCorner = (clientX: number, clientY: number) => {
    if (draggingCornerIdx === null || !cropContainerRef.current || !editingPage) return;
    const rect = cropContainerRef.current.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));

    const updatedCorners = cloneCorners(editingPage.corners);
    updatedCorners[draggingCornerIdx] = { x: nx, y: ny };
    setEditingPage({
      ...editingPage,
      corners: updatedCorners,
      uncertainBorders: false,
      isCropped: !isFullFrameCorners(updatedCorners),
    });
  };

  const applyInspectorChanges = async (
    nextCorners: [Point2D, Point2D, Point2D, Point2D],
    nextFilter: ScanFilterType,
    nextRot: number,
    nextBright: number,
    nextContrast: number,
    clearUncertain = false
  ) => {
    if (!editingPage || editingPage.preserveOriginalPdfPage) return;
    setIsInspectorBusy(true);
    try {
      const proc = await processScannedPageToBlob(
        editingPage.originalUrl,
        nextCorners,
        nextFilter,
        nextRot,
        nextBright,
        nextContrast,
        1900
      );

      if (editingPage.processedUrl !== editingPage.originalUrl) {
        URL.revokeObjectURL(editingPage.processedUrl);
      }
      if (
        editingPage.thumbUrl !== editingPage.originalUrl &&
        editingPage.thumbUrl !== editingPage.processedUrl
      ) {
        URL.revokeObjectURL(editingPage.thumbUrl);
      }

      const updatedPage: ScannedPage = {
        ...editingPage,
        corners: nextCorners,
        filter: nextFilter,
        rotation: nextRot,
        brightness: nextBright,
        contrast: nextContrast,
        processedBlob: proc.processedBlob,
        processedUrl: URL.createObjectURL(proc.processedBlob),
        thumbUrl: URL.createObjectURL(proc.thumbBlob),
        processedWidth: proc.width,
        processedHeight: proc.height,
        isCropped: !isFullFrameCorners(nextCorners),
        uncertainBorders: clearUncertain ? false : editingPage.uncertainBorders,
      };

      setEditingPage(updatedPage);
      setPages((prev) => prev.map((p) => (p.id === updatedPage.id ? updatedPage : p)));
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Errore nell’aggiornamento dell’anteprima.'
      );
    } finally {
      setIsInspectorBusy(false);
    }
  };

  const handleMovePage = (pageId: string, dir: -1 | 1) => {
    setPages((prev) => {
      const idx = prev.findIndex((p) => p.id === pageId);
      if (idx < 0) return prev;
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      [copy[idx], copy[target]] = [copy[target], copy[idx]];
      return copy;
    });
  };

  const handleDeletePage = (pageId: string) => {
    setPages((prev) => {
      const target = prev.find((p) => p.id === pageId);
      if (target) revokeScannedPageUrls(target);
      const next = prev.filter((p) => p.id !== pageId);
      clearUnusedPdfBuffers(next);
      return next;
    });
  };

  const handleClearAll = () => {
    if (batchTask.active) return;
    for (const p of pages) {
      revokeScannedPageUrls(p);
    }
    clearUnusedPdfBuffers([]);
    setPages([]);
    setEditingPage(null);
    setGridPage(1);
    setViewFilter('all');
  };

  const progressPercent =
    batchTask.total > 0 ? Math.min(100, Math.round((batchTask.done / batchTask.total) * 100)) : 0;

  return (
    <div className="flex-1 min-h-0 w-full flex flex-col md:flex-row overflow-hidden">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.png,.jpg,.jpeg,.webp,.bmp,.svg,application/pdf,image/*"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            handleIngestFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Notifica stato compatta */}
      {statusMessage && (
        <div className="fixed bottom-4 right-4 z-50 px-3.5 py-2 rounded-[6px] bg-[var(--bg-panel)] border border-[var(--accent)] text-[var(--text-primary)] text-xs font-semibold flex items-center gap-2">
          <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* COLONNA SINISTRA: Zona rilascio + Avvisi + Griglia pagine */}
      <section className="flex-1 min-w-0 flex flex-col min-h-0 h-full">
        {/* Intestazione */}
        <header className="h-[52px] px-4 bg-[var(--bg-panel)] border-b border-[var(--border)] flex items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-baseline gap-2.5 min-w-0 overflow-hidden">
            <h1 className="text-[15px] font-bold text-[var(--text-primary)] truncate">
              Scansiona documenti
            </h1>
            <span className="text-xs text-[var(--text-secondary)] truncate hidden lg:inline">
              {pages.length} {pages.length === 1 ? 'pagina caricata' : 'pagine caricate'}
              {pages.length > 0
                ? ` · ${croppedCount} ritagliate · ${uncertainCount} bordi incerti · ${preservedDigitalCount} PDF digitale`
                : ''}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {pages.length > 0 && (
              <>
                <button
                  type="button"
                  disabled={batchTask.active}
                  onClick={() => handleApplyFilterToAll(defaultFilter)}
                  className="h-8 px-2.5 text-xs ui-btn-secondary cursor-pointer whitespace-nowrap"
                >
                  <span className="hidden lg:inline">Applica filtro a tutte</span>
                  <span className="lg:hidden">Applica filtro</span>
                </button>
                <button
                  type="button"
                  disabled={batchTask.active}
                  onClick={handleClearAll}
                  className="h-8 px-2.5 text-xs ui-btn-secondary cursor-pointer whitespace-nowrap"
                >
                  Svuota tutto
                </button>
              </>
            )}
          </div>
        </header>

        {/* Barra avanzamento lotto + Pulsante Annulla */}
        {batchTask.active && (
          <div className="mx-4 mt-3 px-3.5 py-2.5 rounded-[6px] bg-[var(--bg-panel)] border border-[var(--accent)] space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin shrink-0" />
                <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                  {batchTask.label}
                </span>
              </div>
              <div className="flex items-center gap-2.5 shrink-0">
                <span className="text-xs font-mono text-[var(--text-secondary)]">
                  {batchTask.done}/{batchTask.total} ({progressPercent}%)
                </span>
                <button
                  type="button"
                  onClick={handleCancelBatch}
                  className="h-7 px-2.5 text-xs ui-btn-primary inline-flex items-center gap-1 cursor-pointer"
                >
                  <StopCircle className="w-3.5 h-3.5" />
                  <span>Annulla</span>
                </button>
              </div>
            </div>
            <div className="w-full h-1.5 rounded-full bg-[var(--border)] overflow-hidden">
              <div
                className="h-full bg-[var(--accent)] transition-all duration-150"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>
        )}

        {/* Errore */}
        {errorMessage && (
          <div className="mx-4 mt-2.5 px-3.5 py-2 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] text-[var(--accent-text)] text-xs flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{errorMessage}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMessage(null)}
              className="font-bold px-1.5 cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {/* Zona di trascinamento compatta */}
        <div
          onDragEnter={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDraggingFiles(true);
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDraggingFiles(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDraggingFiles(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDraggingFiles(false);
            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
              handleIngestFiles(e.dataTransfer.files);
            }
          }}
          onClick={() => !batchTask.active && fileInputRef.current?.click()}
          className={`mx-4 mt-2.5 mb-2 px-3.5 py-2.5 rounded-[8px] border border-dashed flex items-center justify-between gap-3 shrink-0 cursor-pointer transition ${
            isDraggingFiles
              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
              : 'border-[var(--border-strong)] bg-[var(--bg-panel)] hover:border-[var(--accent)]'
          }`}
        >
          <div className="flex items-center gap-3 flex-1 min-w-0">
            <div className="w-8 h-8 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] text-[var(--accent)] flex items-center justify-center shrink-0">
              <ScanLine className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                Trascina qui PDF e foto insieme: rilevamento bordi e raddrizzamento automatici
              </div>
              <div className="text-[11.5px] text-[var(--text-muted)] truncate">
                I file originali non vengono mai modificati · Gestione fluida oltre 100 pagine con Annulla
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={batchTask.active}
            onClick={(e) => {
              e.stopPropagation();
              fileInputRef.current?.click();
            }}
            className="h-8 px-3 text-xs ui-btn-accent-soft inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <span>+ Aggiungi PDF / Immagini</span>
          </button>
        </div>

        {/* Avviso tutela pagine PDF con testo digitale nativo */}
        {preservedDigitalCount > 0 && (
          <div className="mx-4 mb-1.5 px-3 py-1.5 rounded-[6px] bg-[var(--bg-panel)] border border-[var(--border-strong)] border-l-[3px] border-l-[var(--accent)] flex items-center justify-between gap-2.5 shrink-0">
            <div className="text-xs text-[var(--text-secondary)] flex-1 min-w-0 truncate" title="Le pagine con testo digitale vettoriale vengono mantenute intatte senza convertirle in immagine salvo tuo consenso">
              <strong className="text-[var(--text-primary)]">
                {preservedDigitalCount}{' '}
                {preservedDigitalCount === 1
                  ? 'pagina contiene già testo digitale vettoriale'
                  : 'pagine contengono già testo digitale vettoriale'}
              </strong>
              :{' '}
              {preservedDigitalCount === 1
                ? 'mantenuta intatta senza convertirla in immagine.'
                : 'mantenute intatte senza convertirle in immagine.'}
            </div>
            <button
              type="button"
              disabled={batchTask.active}
              onClick={() => handleConsentRasterizeDigital()}
              className="h-7 px-2.5 text-[11.5px] ui-btn-secondary shrink-0 whitespace-nowrap cursor-pointer"
            >
              Converti con consenso
            </button>
          </div>
        )}

        {/* Avviso bordi incerti (nessun ritaglio automatico) */}
        {uncertainCount > 0 && (
          <div className="mx-4 mb-1.5 px-3 py-1.5 rounded-[6px] bg-[var(--bg-panel)] border border-[var(--border-strong)] border-l-[3px] border-l-[var(--accent)] flex items-center justify-between gap-2.5 shrink-0">
            <div className="text-xs text-[var(--text-secondary)] flex-1 min-w-0 truncate" title="Nessun ritaglio automatico applicato alle pagine con bordi incerti">
              <strong className="text-[var(--text-primary)]">
                {uncertainCount}{' '}
                {uncertainCount === 1 ? 'pagina con bordi incerti' : 'pagine con bordi incerti'}
              </strong>
              : nessun ritaglio applicato per sicurezza. Puoi regolare manualmente i 4 angoli.
            </div>
            <button
              type="button"
              onClick={() => {
                setViewFilter(viewFilter === 'uncertain' ? 'all' : 'uncertain');
                setGridPage(1);
              }}
              className="h-7 px-2.5 text-[11.5px] ui-btn-secondary shrink-0 whitespace-nowrap cursor-pointer"
            >
              {viewFilter === 'uncertain' ? 'Mostra tutte' : 'Filtra bordi incerti'}
            </button>
          </div>
        )}

        {/* Barra filtri vista e paginazione */}
        <div className="mx-4 mb-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: `Tutte (${pages.length})` },
                { id: 'uncertain', label: `Bordi incerti (${uncertainCount})` },
                { id: 'digital', label: `Testo digitale (${preservedDigitalCount})` },
              ] as const
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => {
                  setViewFilter(pill.id);
                  setGridPage(1);
                }}
                className={`h-7 px-2.5 rounded-[6px] text-xs border transition cursor-pointer ${
                  viewFilter === pill.id
                    ? 'bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-fg)] font-semibold'
                    : 'bg-[var(--bg-panel)] border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2.5">
            <span className="text-[11.5px] text-[var(--text-muted)] hidden xl:inline">
              Clicca &ldquo;Prima / Dopo&rdquo; su una pagina per regolare manualmente i 4 angoli
            </span>
            {totalGridPages > 1 && (
              <div className="flex items-center gap-1 px-2 h-7 rounded-[6px] bg-[var(--bg-panel)] border border-[var(--border)] text-xs">
                <button
                  type="button"
                  onClick={() => setGridPage((g) => Math.max(1, g - 1))}
                  disabled={safeGridPage <= 1}
                  className="px-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
                >
                  ‹
                </button>
                <span className="font-mono text-[11px]">
                  Vista {safeGridPage}/{totalGridPages}
                </span>
                <button
                  type="button"
                  onClick={() => setGridPage((g) => Math.min(totalGridPages, g + 1))}
                  disabled={safeGridPage >= totalGridPages}
                  className="px-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer"
                >
                  ›
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Griglia pagine caricate */}
        <div className="flex-1 min-h-0 overflow-y-auto mx-4 mb-3 pr-0.5">
          {pages.length === 0 ? (
            <div className="h-full min-h-[180px] rounded-[8px] border border-[var(--border)] bg-[var(--bg-panel)] flex flex-col items-center justify-center text-center p-6">
              <FileText className="w-7 h-7 text-[var(--text-muted)] mb-2" />
              <div className="text-[13px] font-semibold text-[var(--text-secondary)]">
                Nessuna pagina caricata
              </div>
              <p className="text-xs text-[var(--text-muted)] max-w-md mt-1">
                Aggiungi PDF e fotografie di documenti: le pagine con bordi netti vengono ritagliate e raddrizzate, quelle incerte segnalate senza tagliarle e i PDF digitali preservati.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3 pb-1">
              {visiblePages.map((page) => {
                const globalIndex = pages.findIndex((p) => p.id === page.id);
                const isFlagged =
                  (page.uncertainBorders && !page.preserveOriginalPdfPage) ||
                  page.preserveOriginalPdfPage;
                const badgeLabel = page.preserveOriginalPdfPage
                  ? 'Testo digitale preservato'
                  : page.uncertainBorders
                  ? 'Bordi incerti · Non ritagliata'
                  : `${FILTER_SHORT_LABEL[page.filter]}${
                      typeof page.ocrText === 'string' ? ' · OCR' : ''
                    }`;

                return (
                  <div
                    key={page.id}
                    className={`rounded-[8px] bg-[var(--bg-panel)] border flex flex-col overflow-hidden ${
                      isFlagged ? 'border-[var(--accent-soft-border)]' : 'border-[var(--border)]'
                    }`}
                  >
                    {/* Barra superiore scheda */}
                    <div className="h-8 px-2.5 bg-[var(--bg-surface)] border-b border-[var(--border)] flex items-center justify-between gap-1.5 text-[11.5px] shrink-0">
                      <span className="font-bold text-[var(--text-primary)] whitespace-nowrap">
                        Pag. {globalIndex + 1}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded-[4px] text-[10.5px] font-semibold truncate border ${
                          isFlagged
                            ? 'bg-[var(--accent-soft)] border-[var(--accent-soft-border)] text-[var(--accent-text)]'
                            : 'bg-[var(--bg-panel)] border-[var(--border-strong)] text-[var(--text-secondary)]'
                        }`}
                      >
                        {badgeLabel}
                      </span>
                    </div>

                    {/* Anteprima pagina */}
                    <div
                      onClick={() => {
                        setEditingPage(page);
                        setInspectorTab(
                          page.uncertainBorders && !page.preserveOriginalPdfPage
                            ? 'crop'
                            : 'compare'
                        );
                      }}
                      className="aspect-[4/4.5] bg-[var(--doc-desk)] p-2.5 flex items-center justify-center overflow-hidden cursor-pointer"
                    >
                      <img
                        src={page.thumbUrl}
                        alt={`Pagina ${globalIndex + 1}`}
                        loading="lazy"
                        style={
                          page.preserveOriginalPdfPage && page.rotation
                            ? { transform: `rotate(${page.rotation}deg)` }
                            : undefined
                        }
                        className="max-w-full max-h-full object-contain bg-white border border-[var(--border-strong)]"
                      />
                    </div>

                    {/* Barra inferiore scheda */}
                    <div className="h-9 px-2.5 border-t border-[var(--border)] bg-[var(--bg-panel)] flex items-center justify-between gap-1.5 shrink-0">
                      <span
                        className="text-[11px] text-[var(--text-muted)] truncate"
                        title={`${page.sourceFileName} (p.${page.sourcePageNumber})`}
                      >
                        {page.sourceFileName}
                      </span>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPage(page);
                            setInspectorTab(
                              page.uncertainBorders && !page.preserveOriginalPdfPage
                                ? 'crop'
                                : 'compare'
                            );
                          }}
                          className={`h-6 px-1.5 rounded-[4px] text-[10.5px] font-medium border cursor-pointer ${
                            page.uncertainBorders && !page.preserveOriginalPdfPage
                              ? 'bg-[var(--accent-soft)] border-[var(--accent-soft-border)] text-[var(--accent-text)] font-semibold'
                              : 'bg-[var(--bg-surface)] border-[var(--border)] text-[var(--text-primary)] hover:border-[var(--border-strong)]'
                          }`}
                        >
                          {page.preserveOriginalPdfPage
                            ? 'Vettoriale'
                            : page.uncertainBorders
                            ? 'Regola angoli'
                            : 'Prima / Dopo'}
                        </button>
                        <button
                          type="button"
                          disabled={batchTask.active}
                          onClick={() => handleQuickRotateCard(page)}
                          title="Ruota pagina di 90°"
                          className="w-6 h-6 rounded-[4px] ui-btn-secondary flex items-center justify-center cursor-pointer"
                        >
                          <RotateCw className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={globalIndex <= 0 || batchTask.active}
                          onClick={() => handleMovePage(page.id, -1)}
                          title="Sposta indietro"
                          className="w-6 h-6 rounded-[4px] ui-btn-secondary flex items-center justify-center cursor-pointer"
                        >
                          <ArrowLeft className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={globalIndex >= pages.length - 1 || batchTask.active}
                          onClick={() => handleMovePage(page.id, 1)}
                          title="Sposta avanti"
                          className="w-6 h-6 rounded-[4px] ui-btn-secondary flex items-center justify-center cursor-pointer"
                        >
                          <ArrowRight className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={batchTask.active}
                          onClick={() => handleDeletePage(page.id)}
                          title="Elimina pagina"
                          className="w-6 h-6 rounded-[4px] ui-btn-secondary hover:text-[var(--accent)] flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* COLONNA DESTRA: Impostazioni scansione + Esportazione sempre visibile */}
      <aside className="w-full md:w-[264px] lg:w-[336px] xl:w-[356px] shrink-0 h-full bg-[var(--bg-panel)] border-t md:border-t-0 md:border-l border-[var(--border)] flex flex-col min-h-0">
        <div className="h-[52px] px-4 border-b border-[var(--border)] flex items-center justify-between shrink-0">
          <span className="text-[14px] font-bold text-[var(--text-primary)]">
            Impostazioni scansione
          </span>
        </div>

        {/* Schede */}
        <div className="grid grid-cols-3 px-4 pt-1.5 border-b border-[var(--border)] shrink-0">
          {(
            [
              { id: 'filter', label: 'Filtro & Pagina' },
              { id: 'ocr', label: 'OCR Locale' },
              { id: 'security', label: 'Sicurezza' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setRightTab(t.id)}
              className={`py-2 text-center text-xs font-semibold border-b-2 transition cursor-pointer ${
                rightTab === t.id
                  ? 'text-[var(--accent)] border-[var(--accent)]'
                  : 'text-[var(--text-secondary)] border-transparent hover:text-[var(--text-primary)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Corpo opzioni scorrevole */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-2.5 space-y-2.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-secondary)]">
              <label htmlFor="scan-output-name">Nome PDF esportato</label>
              <span>.pdf</span>
            </div>
            <input
              id="scan-output-name"
              type="text"
              value={outputName}
              onChange={(e) => setOutputName(e.target.value)}
              className="w-full h-[34px] px-2.5 text-xs ui-input"
            />
          </div>

          {rightTab === 'filter' && (
            <>
              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-[var(--text-secondary)] block">
                  Filtro predefinito
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {FILTER_OPTIONS.map((f) => {
                    const active = defaultFilter === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        disabled={batchTask.active}
                        onClick={() => handleApplyFilterToAll(f.id)}
                        className={`p-2 rounded-[6px] border text-left transition cursor-pointer ${
                          active
                            ? 'bg-[var(--accent-soft)] border-[var(--accent)]'
                            : 'bg-[var(--bg-surface)] border-[var(--border)] hover:border-[var(--border-strong)]'
                        }`}
                      >
                        <div
                          className={`text-xs font-semibold ${
                            active ? 'text-[var(--accent-text)]' : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {f.label}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{f.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-[var(--text-secondary)] block">
                  Formato pagina PDF
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPageFormat('a4')}
                    className={`h-[34px] rounded-[6px] text-xs border transition cursor-pointer ${
                      pageFormat === 'a4'
                        ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent-text)] font-semibold'
                        : 'bg-[var(--bg-surface)] border-[var(--border)] text-[var(--text-secondary)] font-medium'
                    }`}
                  >
                    A4 centrato
                  </button>
                  <button
                    type="button"
                    onClick={() => setPageFormat('fit')}
                    className={`h-[34px] rounded-[6px] text-xs border transition cursor-pointer ${
                      pageFormat === 'fit'
                        ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent-text)] font-semibold'
                        : 'bg-[var(--bg-surface)] border-[var(--border)] text-[var(--text-secondary)] font-medium'
                    }`}
                  >
                    Adatta a ritaglio
                  </button>
                </div>
              </div>

              <label className="p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] flex items-center justify-between gap-2.5 cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Ritaglio e prospettiva auto
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Non ritaglia se i bordi sono incerti
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={autoCrop}
                  onChange={(e) => setAutoCrop(e.target.checked)}
                  className="w-4 h-4 accent-[var(--accent)] cursor-pointer"
                />
              </label>

              <div className="p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] space-y-2">
                <label className="flex items-center justify-between gap-2.5 cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      OCR locale (Italiano + Inglese)
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Tesseract offline · {ocrDoneCount}/{Math.max(pages.length, scanTargetCount)} già lette
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={ocrEnabled}
                    onChange={(e) => setOcrEnabled(e.target.checked)}
                    className="w-4 h-4 accent-[var(--accent)] cursor-pointer"
                  />
                </label>

                {ocrEnabled && (
                  <div className="pt-2 border-t border-[var(--border)] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11.5px] text-[var(--text-secondary)]">Lingua:</span>
                      <select
                        value={ocrLang}
                        onChange={(e) => setOcrLang(e.target.value as OcrLangType)}
                        className="h-7 px-2 text-xs ui-input"
                      >
                        {OCR_LANG_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    {pages.length > 0 && (
                      <button
                        type="button"
                        disabled={batchTask.active}
                        onClick={handleRunBatchOcr}
                        className="w-full h-8 px-3 text-xs ui-btn-secondary font-semibold cursor-pointer"
                      >
                        Riconosci testo ora ({ocrDoneCount}/{pages.length} già lette)
                      </button>
                    )}
                  </div>
                )}
              </div>

              <label className="p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] flex items-center justify-between gap-2.5 cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Rimuovi metadati ed EXIF
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Attivo di default sul PDF finale
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={stripMetadata}
                  onChange={(e) => setStripMetadata(e.target.checked)}
                  className="w-4 h-4 accent-[var(--accent)] cursor-pointer"
                />
              </label>
            </>
          )}

          {rightTab === 'ocr' && (
            <div className="space-y-3">
              <label className="p-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] flex items-center justify-between gap-2.5 cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Incorpora testo ricercabile (OCR)
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Riconoscimento locale tramite WebAssembly
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={ocrEnabled}
                  onChange={(e) => setOcrEnabled(e.target.checked)}
                  className="w-4 h-4 accent-[var(--accent)] cursor-pointer"
                />
              </label>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[var(--text-secondary)] block">
                  Lingua riconoscimento
                </label>
                <select
                  value={ocrLang}
                  onChange={(e) => setOcrLang(e.target.value as OcrLangType)}
                  className="w-full h-[34px] px-2.5 text-xs ui-input"
                >
                  {OCR_LANG_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                disabled={pages.length === 0 || batchTask.active}
                onClick={handleRunBatchOcr}
                className="w-full h-9 px-3 text-xs ui-btn-accent-soft flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Languages className="w-3.5 h-3.5" />
                <span>Riconosci testo ora ({ocrDoneCount}/{pages.length} già lette)</span>
              </button>

              <p className="text-[11.5px] text-[var(--text-muted)] leading-relaxed">
                I dizionari Italiano e Inglese sono inclusi nell&apos;applicazione. Le pagine PDF che possiedono già testo digitale vettoriale conservano il proprio testo nativo senza bisogno di OCR.
              </p>
            </div>
          )}

          {rightTab === 'security' && (
            <div className="space-y-3">
              <label className="p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] flex items-center justify-between gap-2.5 cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Rimuovi metadati ed EXIF
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Azzera autore, date, software e dati GPS
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={stripMetadata}
                  onChange={(e) => setStripMetadata(e.target.checked)}
                  className="w-4 h-4 accent-[var(--accent)] cursor-pointer"
                />
              </label>

              <label className="p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] flex items-center justify-between gap-2.5 cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Protezione con Password
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Crittografia locale AES-256 sul PDF esportato
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={securityEnabled}
                  onChange={(e) => {
                    setSecurityEnabled(e.target.checked);
                    setErrorMessage(null);
                  }}
                  className="w-4 h-4 accent-[var(--accent)] cursor-pointer"
                />
              </label>

              {securityEnabled && (
                <div className="p-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] space-y-2.5">
                  <div>
                    <label className="text-xs font-semibold text-[var(--text-secondary)] block mb-1">
                      Password di apertura
                    </label>
                    <div className="relative">
                      <Lock className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="password"
                        placeholder="Inserisci password..."
                        value={userPassword}
                        onChange={(e) => {
                          setUserPassword(e.target.value);
                          setErrorMessage(null);
                        }}
                        className="w-full h-[34px] pl-8 pr-2.5 text-xs ui-input"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5 pt-2 border-t border-[var(--border)]">
                    <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowPrinting}
                        onChange={(e) => setAllowPrinting(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                      <span>Permetti stampa</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowCopying}
                        onChange={(e) => setAllowCopying(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                      <span>Permetti copia testo</span>
                    </label>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer fisso con pulsante principale sempre visibile */}
        <div className="shrink-0 px-4 py-3 border-t border-[var(--border)] bg-[var(--bg-panel)] space-y-2">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>{pages.length} pagine totali</span>
            <strong className="text-[var(--text-primary)] font-semibold">
              {securityEnabled
                ? 'AES-256 attivo'
                : ocrEnabled
                ? `OCR ${ocrLang.toUpperCase()} attivo`
                : stripMetadata
                ? 'Metadati rimossi'
                : 'Pronto'}
            </strong>
          </div>

          <button
            type="button"
            onClick={() => handleExportPdf(false)}
            disabled={pages.length === 0 || batchTask.active}
            className="w-full h-[40px] px-4 text-[13px] ui-btn-primary flex items-center justify-center gap-2 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Esporta PDF Scansionato</span>
          </button>

          {onOpenInReader && (
            <button
              type="button"
              onClick={() => handleExportPdf(true)}
              disabled={pages.length === 0 || batchTask.active}
              className="w-full h-8 px-3 text-xs ui-btn-secondary flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Apri nel Lettore</span>
            </button>
          )}
        </div>
      </aside>

      {/* MODALE ISPETTORE: Prima / Dopo + Correzione Manuale 4 Angoli + Testo OCR */}
      {editingPage && (
        <div className="fixed inset-0 z-50 bg-[var(--bg-app)] flex flex-col">
          <div className="h-[52px] px-4 border-b border-[var(--border)] bg-[var(--bg-panel)] flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setEditingPage(null)}
                className="w-8 h-8 ui-btn-secondary flex items-center justify-center shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
              <div className="min-w-0">
                <div className="text-xs sm:text-sm font-bold text-[var(--text-primary)] truncate">
                  {editingPage.sourceFileName} — Pagina {editingPage.sourcePageNumber}
                </div>
                {editingPage.uncertainBorders && !editingPage.preserveOriginalPdfPage && (
                  <div className="text-[11px] text-[var(--accent-text)] font-semibold truncate">
                    {editingPage.uncertainReason ||
                      'Bordi incerti: nessun ritaglio applicato in automatico'}
                  </div>
                )}
                {editingPage.preserveOriginalPdfPage && (
                  <div className="text-[11px] text-[var(--text-secondary)] font-semibold truncate">
                    Pagina PDF con testo digitale nativo (mantenuta vettoriale)
                  </div>
                )}
              </div>
            </div>

            {!editingPage.preserveOriginalPdfPage && (
              <div className="flex items-center gap-1 bg-[var(--bg-surface)] p-0.5 rounded-[6px] border border-[var(--border)] text-xs font-semibold shrink-0">
                <button
                  type="button"
                  onClick={() => setInspectorTab('compare')}
                  className={`h-7 px-2.5 rounded-[4px] flex items-center gap-1.5 cursor-pointer ${
                    inspectorTab === 'compare'
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Columns2 className="w-3.5 h-3.5" />
                  <span>Prima / Dopo</span>
                </button>
                <button
                  type="button"
                  onClick={() => setInspectorTab('crop')}
                  className={`h-7 px-2.5 rounded-[4px] flex items-center gap-1.5 cursor-pointer ${
                    inspectorTab === 'crop'
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Crop className="w-3.5 h-3.5" />
                  <span>Correggi 4 Angoli</span>
                </button>
                {typeof editingPage.ocrText === 'string' && (
                  <button
                    type="button"
                    onClick={() => setInspectorTab('ocr')}
                    className={`h-7 px-2.5 rounded-[4px] flex items-center gap-1.5 cursor-pointer ${
                      inspectorTab === 'ocr'
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Languages className="w-3.5 h-3.5" />
                    <span>Testo OCR</span>
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => setEditingPage(null)}
              className="h-8 px-3.5 text-xs ui-btn-primary shrink-0 cursor-pointer"
            >
              Chiudi
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-auto p-4 flex items-center justify-center relative">
            {isInspectorBusy && (
              <div
                className="absolute inset-0 z-30 flex items-center justify-center gap-2 text-xs font-semibold text-white"
                style={{ backgroundColor: 'var(--overlay-bg)' }}
              >
                <Loader2 className="w-4 h-4 text-[var(--accent)] animate-spin" />
                <span>Aggiornamento pagina...</span>
              </div>
            )}

            {editingPage.preserveOriginalPdfPage ? (
              <div className="max-w-lg w-full rounded-[8px] bg-[var(--bg-panel)] border border-[var(--border-strong)] p-5 text-center space-y-3.5">
                <img
                  src={editingPage.thumbUrl}
                  alt="Anteprima PDF digitale"
                  className="max-h-[46vh] mx-auto border border-[var(--border)] bg-white"
                />
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-[var(--text-primary)]">
                    Questa pagina contiene già testo digitale nativo
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Verrà copiata nel PDF finale come pagina vettoriale originale. Se preferisci trasformarla in un&apos;immagine scansionata per applicare ritaglio o filtri, conferma qui sotto.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleConsentRasterizeDigital(editingPage.id)}
                  className="h-9 px-4 text-xs ui-btn-primary cursor-pointer"
                >
                  Converti questa pagina in scansione immagine (confermo)
                </button>
              </div>
            ) : inspectorTab === 'compare' ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-5xl w-full items-center">
                <div className="space-y-1.5 text-center">
                  <span className="inline-block px-2.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border)] text-[var(--text-secondary)] text-xs font-semibold">
                    PRIMA (Originale)
                  </span>
                  <div className="bg-[var(--doc-desk)] border border-[var(--border)] rounded-[8px] p-3 flex items-center justify-center min-h-[260px]">
                    <img
                      src={editingPage.originalUrl}
                      alt="Prima"
                      className="max-h-[58vh] max-w-full object-contain"
                    />
                  </div>
                </div>

                <div className="space-y-1.5 text-center">
                  <span className="inline-block px-2.5 py-0.5 rounded bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-semibold">
                    DOPO ({FILTER_SHORT_LABEL[editingPage.filter]})
                  </span>
                  <div className="bg-[var(--doc-desk)] border border-[var(--border)] rounded-[8px] p-3 flex items-center justify-center min-h-[260px]">
                    <img
                      src={editingPage.processedUrl}
                      alt="Dopo"
                      className="max-h-[58vh] max-w-full object-contain"
                    />
                  </div>
                </div>
              </div>
            ) : inspectorTab === 'crop' ? (
              <div
                ref={cropContainerRef}
                className="relative inline-block select-none touch-none"
                onPointerMove={(e) => updateInspectorCorner(e.clientX, e.clientY)}
                onPointerUp={() => setDraggingCornerIdx(null)}
                onPointerCancel={() => setDraggingCornerIdx(null)}
              >
                <img
                  src={editingPage.originalUrl}
                  alt="Regolazione angoli"
                  className="max-h-[64vh] max-w-full object-contain pointer-events-none select-none"
                  draggable={false}
                />
                <svg
                  className="absolute inset-0 w-full h-full pointer-events-none"
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                >
                  <polygon
                    points={editingPage.corners.map((c) => `${c.x * 100},${c.y * 100}`).join(' ')}
                    fill="rgba(225, 29, 72, 0.16)"
                    stroke="#e11d48"
                    strokeWidth="0.7"
                  />
                </svg>

                {editingPage.corners.map((corner, idx) => (
                  <div
                    key={idx}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                      setDraggingCornerIdx(idx);
                    }}
                    style={{
                      left: `${corner.x * 100}%`,
                      top: `${corner.y * 100}%`,
                    }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full flex items-center justify-center cursor-grab active:cursor-grabbing touch-none"
                  >
                    <div className="w-4 h-4 rounded-full bg-[var(--accent)] border-2 border-white" />
                  </div>
                ))}
              </div>
            ) : (
              <div className="max-w-3xl w-full rounded-[8px] bg-[var(--bg-panel)] border border-[var(--border)] p-4 space-y-2.5">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">
                  Testo riconosciuto tramite OCR locale ({editingPage.ocrLang?.toUpperCase()}):
                </div>
                <textarea
                  readOnly
                  value={editingPage.ocrText || '(Nessun testo rilevato in questa pagina)'}
                  className="w-full h-72 p-3 text-xs ui-input font-mono"
                />
              </div>
            )}
          </div>

          {!editingPage.preserveOriginalPdfPage && (
            <div className="border-t border-[var(--border)] bg-[var(--bg-panel)] px-4 py-2.5 shrink-0">
              {inspectorTab === 'crop' ? (
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={async () => {
                      const det = await detectDocumentCorners(editingPage.originalUrl);
                      setEditingPage({
                        ...editingPage,
                        corners: cloneCorners(det.corners),
                        uncertainBorders: !det.confident,
                        uncertainReason: det.reason,
                      });
                    }}
                    className="h-8 px-3 text-xs ui-btn-secondary flex items-center gap-1.5 cursor-pointer"
                  >
                    <ScanLine className="w-3.5 h-3.5" />
                    <span>Auto-Rileva Bordi</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setEditingPage({
                        ...editingPage,
                        corners: cloneCorners(FULL_FRAME_CORNERS),
                        uncertainBorders: false,
                        isCropped: false,
                      })
                    }
                    className="h-8 px-3 text-xs ui-btn-secondary flex items-center gap-1.5 cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                    <span>Pagina Intera (Non ritagliare)</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await applyInspectorChanges(
                        editingPage.corners,
                        editingPage.filter,
                        editingPage.rotation,
                        editingPage.brightness,
                        editingPage.contrast,
                        true
                      );
                      setInspectorTab('compare');
                    }}
                    className="h-8 px-3.5 text-xs ui-btn-primary flex items-center gap-1.5 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Applica Angoli &amp; Raddrizza</span>
                  </button>
                </div>
              ) : (
                <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {FILTER_OPTIONS.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() =>
                          applyInspectorChanges(
                            editingPage.corners,
                            f.id,
                            editingPage.rotation,
                            editingPage.brightness,
                            editingPage.contrast
                          )
                        }
                        className={`h-7 px-2.5 rounded-[6px] text-xs border transition cursor-pointer ${
                          editingPage.filter === f.id
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] font-semibold'
                            : 'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() =>
                        applyInspectorChanges(
                          editingPage.corners,
                          editingPage.filter,
                          (editingPage.rotation + 90) % 360,
                          editingPage.brightness,
                          editingPage.contrast
                        )
                      }
                      className="h-7 px-2.5 text-xs ui-btn-secondary flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                      <span>Ruota 90°</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-4 text-xs text-[var(--text-secondary)]">
                    <label className="flex items-center gap-1.5">
                      <Sliders className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                      <span>Lum.</span>
                      <input
                        type="range"
                        min={-30}
                        max={30}
                        step={5}
                        value={editingPage.brightness}
                        onChange={(e) =>
                          applyInspectorChanges(
                            editingPage.corners,
                            editingPage.filter,
                            editingPage.rotation,
                            Number(e.target.value),
                            editingPage.contrast
                          )
                        }
                        className="w-20 accent-[var(--accent)]"
                      />
                    </label>
                    <label className="flex items-center gap-1.5">
                      <span>Contr.</span>
                      <input
                        type="range"
                        min={-30}
                        max={30}
                        step={5}
                        value={editingPage.contrast}
                        onChange={(e) =>
                          applyInspectorChanges(
                            editingPage.corners,
                            editingPage.filter,
                            editingPage.rotation,
                            editingPage.brightness,
                            Number(e.target.value)
                          )
                        }
                        className="w-20 accent-[var(--accent)]"
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

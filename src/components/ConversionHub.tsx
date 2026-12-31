import React, { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import type { ProcessFileItem, ConversionOptions, QualityPreset } from '../types';
import { detectFileCategory, mergeAndConvertFiles, type MergeResult } from '../utils/fileConverter';
import {
  UploadCloud,
  Trash2,
  ArrowUp,
  ArrowDown,
  RotateCw,
  Lock,
  AlertCircle,
  Loader2,
  Download,
  BookOpen,
  FolderPlus,
  Folder,
  Search,
  CheckSquare,
  Square,
  CheckCircle2,
} from 'lucide-react';
import confetti from 'canvas-confetti';

interface ConversionHubProps {
  onOpenInReader: (file: File, name: string) => void;
}

// Helper to scan files recursively from drop dataTransfer using WebKit Entry API
async function scanFilesFromDataTransfer(
  dataTransfer: DataTransfer
): Promise<{ file: File; relativePath?: string; folder?: string }[]> {
  const items = dataTransfer.items;
  const collected: { file: File; relativePath?: string; folder?: string }[] = [];

  if (items && items.length > 0 && typeof (items[0] as any).webkitGetAsEntry === 'function') {
    const queue: { entry: any; path: string }[] = [];

    for (let i = 0; i < items.length; i++) {
      const entry = (items[i] as any).webkitGetAsEntry();
      if (entry) {
        queue.push({ entry, path: '' });
      }
    }

    while (queue.length > 0) {
      const current = queue.shift()!;
      const entry = current.entry;
      const path = current.path;

      if (entry.isFile) {
        await new Promise<void>((resolve) => {
          entry.file(
            (file: File) => {
              const relPath = path ? `${path}/${file.name}` : file.name;
              const folderPart = path || undefined;
              collected.push({ file, relativePath: relPath, folder: folderPart });
              resolve();
            },
            () => resolve()
          );
        });
      } else if (entry.isDirectory) {
        const dirReader = entry.createReader();
        const dirPath = path ? `${path}/${entry.name}` : entry.name;

        let hasMore = true;
        while (hasMore) {
          const batch: any[] = await new Promise((resolve) => {
            dirReader.readEntries(
              (entries: any[]) => resolve(entries || []),
              () => resolve([])
            );
          });

          if (batch.length === 0) {
            hasMore = false;
          } else {
            for (const childEntry of batch) {
              queue.push({ entry: childEntry, path: dirPath });
            }
          }
        }
      }
    }

    if (collected.length > 0) {
      return collected;
    }
  }

  if (dataTransfer.files && dataTransfer.files.length > 0) {
    return Array.from(dataTransfer.files).map((file) => ({
      file,
      relativePath: (file as any).webkitRelativePath || file.name,
      folder: (file as any).webkitRelativePath
        ? (file as any).webkitRelativePath.split('/').slice(0, -1).join('/')
        : undefined,
    }));
  }

  return [];
}

type CategoryFilter = 'all' | 'pdf' | 'office' | 'image' | 'spreadsheet' | 'code';

export const ConversionHub: React.FC<ConversionHubProps> = ({ onOpenInReader }) => {
  const [fileItems, setFileItems] = useState<ProcessFileItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [searchTerm, setSearchTerm] = useState('');
  const [filterCategory, setFilterCategory] = useState<CategoryFilter>('all');
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [progressStatus, setProgressStatus] = useState('');
  const [convertedPdfBlob, setConvertedPdfBlob] = useState<Blob | null>(null);
  const [convertedPdfUrl, setConvertedPdfUrl] = useState<string | null>(null);
  const [conversionWarnings, setConversionWarnings] = useState<{ fileName: string; error: string }[]>([]);
  const [conversionFatalError, setConversionFatalError] = useState<string | null>(null);
  const [showWarningsDetails, setShowWarningsDetails] = useState(false);

  const [options, setOptions] = useState<ConversionOptions>({
    outputFileName: 'AontasPDF_Unione_Completa.pdf',
    quality: {
      preset: 'print-300',
      dpi: 300,
      jpegQuality: 0.95,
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
      text: 'CONFIDENZIALE',
      opacity: 0.25,
      fontSize: 44,
      rotation: 45,
      color: '#E11D48',
      layout: 'center',
    },
    pageNumber: {
      enabled: true,
      format: 'page_of_total',
      position: 'bottom-center',
      fontSize: 9,
    },
    pageSize: 'a4',
    pageOrientation: 'auto',
    margins: 'standard',
    stripMetadata: true,
  });

  const [activeTabSettings, setActiveTabSettings] = useState<'quality' | 'watermark' | 'security'>('quality');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (folderInputRef.current) {
      folderInputRef.current.setAttribute('webkitdirectory', '');
      folderInputRef.current.setAttribute('directory', '');
    }
  }, []);

  const handleAddRawFiles = useCallback((entries: { file: File; relativePath?: string; folder?: string }[]) => {
    if (entries.length === 0) return;

    const legacyErrors: { fileName: string; error: string }[] = [];
    const validEntries = entries.filter(({ file }) => {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      if (ext === 'doc' || ext === 'ppt') {
        legacyErrors.push({
          fileName: file.name,
          error: `Formato legacy .${ext.toUpperCase()} non supportato. Salva il file come .${
            ext === 'doc' ? 'DOCX' : 'PPTX'
          } e riprova.`,
        });
        return false;
      }
      return true;
    });

    if (validEntries.length === 0) {
      if (legacyErrors.length > 0) {
        setConversionWarnings(legacyErrors);
        setShowWarningsDetails(true);
      }
      return;
    }

    const newItems: ProcessFileItem[] = validEntries.map(({ file, relativePath, folder }) => {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      const category = detectFileCategory(file);

      let previewUrl: string | undefined = undefined;
      if (category === 'image' && file.size < 20 * 1024 * 1024) {
        try {
          previewUrl = URL.createObjectURL(file);
        } catch {
          // ignore preview error
        }
      }

      return {
        id: `${file.name}-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
        file,
        name: file.name,
        size: file.size,
        type: file.type || ext,
        extension: (ext || 'FILE').toUpperCase(),
        category,
        status: 'ready',
        selectedPages: 'all',
        rotation: 0,
        previewUrl,
        relativePath: relativePath || file.name,
        folder:
          folder ||
          (relativePath && relativePath.includes('/')
            ? relativePath.split('/').slice(0, -1).join('/')
            : undefined),
      };
    });

    setFileItems((prev) => [...prev, ...newItems]);
    setConvertedPdfBlob(null);
    setConvertedPdfUrl(null);
    setConversionWarnings(legacyErrors);
    if (legacyErrors.length > 0) setShowWarningsDetails(true);
  }, []);

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const files = Array.from(e.target.files).map((file) => ({
        file,
        relativePath: file.name,
      }));
      handleAddRawFiles(files);
      e.target.value = '';
    }
  };

  const handleFolderInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const files = Array.from(e.target.files).map((file) => {
        const relPath = (file as any).webkitRelativePath || file.name;
        const folderPart = relPath.includes('/') ? relPath.split('/').slice(0, -1).join('/') : undefined;
        return {
          file,
          relativePath: relPath,
          folder: folderPart,
        };
      });
      handleAddRawFiles(files);
      e.target.value = '';
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    try {
      const scanned = await scanFilesFromDataTransfer(e.dataTransfer);
      if (scanned.length > 0) {
        handleAddRawFiles(scanned);
      }
    } catch {
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        const files = Array.from(e.dataTransfer.files).map((file) => ({
          file,
          relativePath: file.name,
        }));
        handleAddRawFiles(files);
      }
    }
  };

  const moveItem = (id: string, direction: 'up' | 'down') => {
    setFileItems((prev) => {
      const index = prev.findIndex((it) => it.id === id);
      if (index === -1) return prev;
      const targetIndex = direction === 'up' ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= prev.length) return prev;

      const updated = [...prev];
      const [moved] = updated.splice(index, 1);
      updated.splice(targetIndex, 0, moved);
      return updated;
    });
  };

  const rotateItem = (id: string) => {
    setFileItems((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, rotation: ((item.rotation || 0) + 90) % 360 } : item
      )
    );
  };

  const handleRotateBatch = () => {
    const idsToRotate = selectedIds.size > 0 ? selectedIds : new Set(fileItems.map((f) => f.id));
    setFileItems((prev) =>
      prev.map((item) =>
        idsToRotate.has(item.id) ? { ...item, rotation: ((item.rotation || 0) + 90) % 360 } : item
      )
    );
  };

  const removeItem = (id: string) => {
    setFileItems((prev) => {
      const target = prev.find((it) => it.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const removeSelectedItems = () => {
    if (selectedIds.size === 0) return;
    setFileItems((prev) => {
      prev.forEach((item) => {
        if (selectedIds.has(item.id) && item.previewUrl) {
          URL.revokeObjectURL(item.previewUrl);
        }
      });
      return prev.filter((item) => !selectedIds.has(item.id));
    });
    setSelectedIds(new Set());
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const sortFiles = (criteria: 'name-asc' | 'name-desc' | 'folder' | 'size' | 'category') => {
    const sorted = [...fileItems];
    if (criteria === 'name-asc') {
      sorted.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    } else if (criteria === 'name-desc') {
      sorted.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
    } else if (criteria === 'folder') {
      sorted.sort((a, b) => (a.folder || '').localeCompare(b.folder || '') || a.name.localeCompare(b.name));
    } else if (criteria === 'size') {
      sorted.sort((a, b) => b.size - a.size);
    } else if (criteria === 'category') {
      sorted.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
    }
    setFileItems(sorted);
  };

  const clearAll = () => {
    fileItems.forEach((item) => {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
    if (convertedPdfUrl) URL.revokeObjectURL(convertedPdfUrl);
    setFileItems([]);
    setSelectedIds(new Set());
    setConvertedPdfBlob(null);
    setConvertedPdfUrl(null);
    setConversionWarnings([]);
    setConversionFatalError(null);
  };

  const handlePresetChange = (preset: QualityPreset) => {
    if (preset === 'print-300') {
      setOptions((prev) => ({
        ...prev,
        quality: { ...prev.quality, preset, dpi: 300, jpegQuality: 0.98, optimizeImages: true },
      }));
    } else if (preset === 'screen-150') {
      setOptions((prev) => ({
        ...prev,
        quality: { ...prev.quality, preset, dpi: 150, jpegQuality: 0.85, optimizeImages: true },
      }));
    } else if (preset === 'compressed-72') {
      setOptions((prev) => ({
        ...prev,
        quality: { ...prev.quality, preset, dpi: 96, jpegQuality: 0.65, optimizeImages: true },
      }));
    } else {
      setOptions((prev) => ({
        ...prev,
        quality: { ...prev.quality, preset },
      }));
    }
  };

  const handleProcess = async () => {
    if (fileItems.length === 0) return;

    if (convertedPdfUrl) URL.revokeObjectURL(convertedPdfUrl);
    setConvertedPdfBlob(null);
    setConvertedPdfUrl(null);
    setConversionFatalError(null);
    setConversionWarnings([]);

    if (options.security.enabled && !(options.security.userPassword || '').trim()) {
      setConversionFatalError('Protezione con password attiva: inserisci una password prima di esportare.');
      setActiveTabSettings('security');
      return;
    }

    try {
      setIsProcessing(true);
      setProgressPercent(2);
      setProgressStatus('Avvio motore di conversione locale...');

      const result: MergeResult = await mergeAndConvertFiles(fileItems, options, (p, status) => {
        setProgressPercent(p);
        setProgressStatus(status);
      });

      const blob = new Blob([result.pdfBytes as any], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);

      setConvertedPdfBlob(blob);
      setConvertedPdfUrl(url);
      setConversionWarnings(result.errors);

      try {
        confetti({
          particleCount: 55,
          spread: 60,
          origin: { y: 0.75 },
          colors: ['#E11D48', '#BE123C', '#94A3B8'],
        });
      } catch {
        // ignore
      }
    } catch (err: any) {
      const msg = `Si è verificato un errore durante la conversione: ${err.message || err}`;
      setConversionFatalError(msg);
      setConversionWarnings([{ fileName: 'Errore Generale', error: msg }]);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDownload = () => {
    if (!convertedPdfUrl) return;
    const link = document.createElement('a');
    link.href = convertedPdfUrl;
    link.download = options.outputFileName.endsWith('.pdf')
      ? options.outputFileName
      : `${options.outputFileName}.pdf`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleOpenConvertedInReader = () => {
    if (!convertedPdfBlob) return;
    const file = new File([convertedPdfBlob], options.outputFileName, { type: 'application/pdf' });
    onOpenInReader(file, options.outputFileName);
  };

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  const totalBatchSize = useMemo(
    () => fileItems.reduce((acc, curr) => acc + curr.size, 0),
    [fileItems]
  );

  const uniqueFoldersCount = useMemo(() => {
    const folders = new Set(fileItems.map((f) => f.folder).filter(Boolean));
    return folders.size;
  }, [fileItems]);

  const categoryCounts = useMemo(() => {
    let pdf = 0;
    let office = 0;
    let image = 0;
    let spreadsheet = 0;
    let code = 0;
    for (const item of fileItems) {
      if (item.category === 'pdf') pdf++;
      else if (item.category === 'image') image++;
      else if (item.category === 'spreadsheet') {
        spreadsheet++;
        office++;
      } else if (item.category === 'document' || item.category === 'presentation') {
        office++;
      } else if (item.category === 'code') {
        code++;
      }
    }
    return { pdf, office, image, spreadsheet, code };
  }, [fileItems]);

  const displayedItems = useMemo(() => {
    return fileItems.filter((item) => {
      const matchSearch =
        searchTerm === '' ||
        item.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (item.folder && item.folder.toLowerCase().includes(searchTerm.toLowerCase()));
      const matchCategory =
        filterCategory === 'all' ||
        (filterCategory === 'office'
          ? item.category === 'document' ||
            item.category === 'presentation' ||
            item.category === 'spreadsheet'
          : item.category === filterCategory);
      return matchSearch && matchCategory;
    });
  }, [fileItems, searchTerm, filterCategory]);

  const toggleSelectAll = () => {
    if (selectedIds.size === displayedItems.length && displayedItems.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(displayedItems.map((it) => it.id)));
    }
  };

  const getCategorySubtitle = (item: ProcessFileItem) => {
    switch (item.category) {
      case 'pdf':
        return 'Documento PDF';
      case 'image':
        return 'Immagine · EXIF rimossi';
      case 'spreadsheet':
        return 'Foglio di calcolo';
      case 'presentation':
        return 'Presentazione · conversione locale';
      case 'code':
        return 'Testo / Codice';
      default:
        return 'Documento · conversione locale';
    }
  };

  return (
    <div className="flex-1 min-h-0 w-full flex flex-col md:flex-row overflow-hidden">
      {/* Input file e cartelle nascosti */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleFileInputChange}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleFolderInputChange}
      />

      {/* COLONNA SINISTRA: Zona rilascio compatta + Coda file */}
      <section className="flex-1 min-w-0 flex flex-col min-h-0 h-full">
        {/* Intestazione immediata */}
        <header className="h-[52px] px-4 bg-[var(--bg-panel)] border-b border-[var(--border)] flex items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-baseline gap-2.5 min-w-0 overflow-hidden">
            <h1 className="text-[15px] font-bold text-[var(--text-primary)] whitespace-nowrap shrink-0">
              Unisci &amp; Converti
            </h1>
            <span className="text-xs text-[var(--text-secondary)] truncate hidden lg:inline">
              {fileItems.length} {fileItems.length === 1 ? 'documento in coda' : 'documenti in coda'}
              {fileItems.length > 0 ? ` · ${formatSize(totalBatchSize)}` : ''}
              {uniqueFoldersCount > 0 ? ` · ${uniqueFoldersCount} cartelle` : ''}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {fileItems.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => sortFiles('name-asc')}
                  className="h-8 px-2.5 text-xs ui-btn-secondary cursor-pointer hidden xl:inline-flex items-center"
                  title="Ordina alfabeticamente A-Z"
                >
                  Ordina A-Z
                </button>
                <select
                  aria-label="Criterio ordinamento"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) sortFiles(e.target.value as any);
                  }}
                  className="h-8 px-2 text-xs ui-input cursor-pointer"
                >
                  <option value="" disabled>
                    Altro ordine...
                  </option>
                  <option value="name-asc">Nome (A-Z)</option>
                  <option value="name-desc">Nome (Z-A)</option>
                  <option value="folder">Cartella</option>
                  <option value="size">Dimensione</option>
                  <option value="category">Formato</option>
                </select>
                <button
                  type="button"
                  onClick={handleRotateBatch}
                  title="Ruota di 90° i file selezionati o l'intera coda"
                  className="h-8 px-2.5 text-xs ui-btn-secondary inline-flex items-center gap-1 cursor-pointer"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  <span className="hidden lg:inline">
                    Ruota {selectedIds.size > 0 ? `(${selectedIds.size})` : ''}
                  </span>
                </button>
                {selectedIds.size > 0 && (
                  <button
                    type="button"
                    onClick={removeSelectedItems}
                    className="h-8 px-2.5 text-xs ui-btn-accent-soft inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>({selectedIds.size})</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={clearAll}
                  className="h-8 px-2.5 text-xs ui-btn-secondary cursor-pointer"
                >
                  Svuota coda
                </button>
              </>
            )}
          </div>
        </header>

        {/* Zona di trascinamento compatta */}
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`mx-4 mt-2.5 mb-2 px-3.5 py-2.5 rounded-[8px] border border-dashed flex items-center justify-between gap-3 shrink-0 transition ${
            isDragging
              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
              : 'border-[var(--border-strong)] bg-[var(--bg-panel)]'
          }`}
        >
          <div className="flex items-center gap-3 flex-1 min-w-0">
            <div className="w-8 h-8 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] text-[var(--accent)] flex items-center justify-center shrink-0">
              <UploadCloud className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                Trascina qui altri file o cartelle per aggiungerli alla coda
              </div>
              <div className="text-[11.5px] text-[var(--text-muted)] truncate">
                PDF, DOCX, ODT, XLSX, PPTX, ODP, immagini JPG/PNG/WebP, TXT, Markdown, HTML
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => folderInputRef.current?.click()}
              className="h-8 px-3 text-xs ui-btn-secondary inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>+ Cartella</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="h-8 px-3 text-xs ui-btn-accent-soft inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>+ Aggiungi file</span>
            </button>
          </div>
        </div>

        {/* Avvisi di conversione (es. file .doc / .ppt rifiutati) */}
        {conversionWarnings.length > 0 && (
          <div className="mx-4 mb-2.5 px-3.5 py-2 rounded-[6px] bg-[var(--bg-panel)] border border-[var(--border-strong)] border-l-[3px] border-l-[var(--accent)] shrink-0 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                {conversionWarnings.length}{' '}
                {conversionWarnings.length === 1
                  ? 'avviso durante la verifica dei file'
                  : 'avvisi durante la verifica dei file'}
              </span>
              <button
                type="button"
                onClick={() => setShowWarningsDetails(!showWarningsDetails)}
                className="text-xs font-semibold text-[var(--accent-text)] hover:underline cursor-pointer"
              >
                {showWarningsDetails ? 'Nascondi dettagli' : 'Mostra dettagli'}
              </button>
            </div>

            {showWarningsDetails && (
              <div className="max-h-24 overflow-y-auto text-[11px] font-mono bg-[var(--bg-surface)] p-2 rounded border border-[var(--border)] space-y-0.5 text-[var(--text-secondary)]">
                {conversionWarnings.map((w, i) => (
                  <div key={i} className="truncate">
                    • <strong className="text-[var(--text-primary)]">{w.fileName}</strong>: {w.error}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Barra ricerca e filtri */}
        <div className="mx-4 mb-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 flex-1 min-w-[180px] max-w-[280px]">
            {fileItems.length > 0 && (
              <button
                type="button"
                onClick={toggleSelectAll}
                title="Seleziona o deseleziona tutti"
                className="w-8 h-8 ui-btn-secondary flex items-center justify-center shrink-0 cursor-pointer"
              >
                {selectedIds.size === displayedItems.length && displayedItems.length > 0 ? (
                  <CheckSquare className="w-3.5 h-3.5 text-[var(--accent)]" />
                ) : (
                  <Square className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                )}
              </button>
            )}
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                placeholder="Filtra file per nome..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full h-8 pl-8 pr-2.5 text-xs ui-input"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: `Tutti (${fileItems.length})` },
                { id: 'pdf', label: `PDF (${categoryCounts.pdf})` },
                { id: 'office', label: `Office (${categoryCounts.office})` },
                { id: 'image', label: `Immagini (${categoryCounts.image})` },
                ...(categoryCounts.code > 0
                  ? [{ id: 'code' as CategoryFilter, label: `Testo (${categoryCounts.code})` }]
                  : []),
              ] as { id: CategoryFilter; label: string }[]
            ).map((pill) => {
              const active = filterCategory === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setFilterCategory(pill.id)}
                  className={`h-7 px-2.5 rounded-[6px] text-xs transition cursor-pointer border ${
                    active
                      ? 'bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-fg)] font-semibold'
                      : 'bg-[var(--bg-panel)] border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Tabella coda documenti */}
        <div className="flex-1 min-h-0 mx-4 mb-3 bg-[var(--bg-panel)] border border-[var(--border)] rounded-[8px] flex flex-col overflow-hidden">
          <div className="h-[34px] px-3.5 bg-[var(--bg-surface)] border-b border-[var(--border)] grid grid-cols-[40px_minmax(0,1fr)_108px] lg:grid-cols-[44px_minmax(0,1fr)_84px_76px_112px] items-center text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] shrink-0">
            <div>#</div>
            <div>Documento</div>
            <div className="hidden lg:block">Dimensione</div>
            <div className="hidden lg:block">Stato</div>
            <div className="text-right">Azioni</div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto">
            {fileItems.length === 0 ? (
              <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-center p-6">
                <div className="text-[13px] font-semibold text-[var(--text-secondary)]">
                  Nessun file in coda
                </div>
                <div className="text-xs text-[var(--text-muted)] mt-1">
                  Usa il pulsante &ldquo;+ Aggiungi file&rdquo; oppure trascina documenti e cartelle qui sopra.
                </div>
              </div>
            ) : displayedItems.length === 0 ? (
              <div className="h-full min-h-[140px] flex items-center justify-center text-xs text-[var(--text-muted)] p-6">
                Nessun documento corrisponde al filtro selezionato.
              </div>
            ) : (
              displayedItems.map((item) => {
                const isSelected = selectedIds.has(item.id);
                const realIndex = fileItems.findIndex((f) => f.id === item.id);
                const isPdf = item.category === 'pdf';
                return (
                  <div
                    key={item.id}
                    className={`min-h-[52px] px-3.5 py-1.5 border-b border-[var(--border)] last:border-b-0 grid grid-cols-[40px_minmax(0,1fr)_108px] lg:grid-cols-[44px_minmax(0,1fr)_84px_76px_112px] items-center gap-1.5 transition ${
                      isSelected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-surface)]'
                    }`}
                  >
                    {/* Selezione + indice */}
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
                      <button
                        type="button"
                        onClick={() => toggleSelect(item.id)}
                        className="text-[var(--text-muted)] hover:text-[var(--accent)] cursor-pointer"
                        aria-label={`Seleziona ${item.name}`}
                      >
                        {isSelected ? (
                          <CheckSquare className="w-3.5 h-3.5 text-[var(--accent)]" />
                        ) : (
                          <Square className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <span className="font-mono text-[11.5px]">
                        {String(realIndex + 1).padStart(2, '0')}
                      </span>
                    </div>

                    {/* Documento */}
                    <div className="flex items-center gap-2.5 min-w-0 pr-1">
                      <div
                        className={`w-[38px] h-[25px] rounded-[4px] text-[10.5px] font-bold flex items-center justify-center shrink-0 border ${
                          isPdf
                            ? 'bg-[var(--accent-soft)] border-[var(--accent-soft-border)] text-[var(--accent-text)]'
                            : 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)]'
                        }`}
                      >
                        {item.extension.slice(0, 4)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div
                          className="text-[13px] font-semibold text-[var(--text-primary)] truncate"
                          title={item.relativePath || item.name}
                        >
                          {item.name}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                          <span className="lg:hidden font-mono">{formatSize(item.size)} ·</span>
                          <span className="truncate">{getCategorySubtitle(item)}</span>
                          {item.folder && (
                            <span
                              className="inline-flex items-center gap-1 truncate max-w-[140px]"
                              title={item.folder}
                            >
                              <Folder className="w-3 h-3 shrink-0" />
                              <span className="truncate">{item.folder}</span>
                            </span>
                          )}
                          {item.rotation ? (
                            <span className="text-[var(--accent-text)] font-semibold">
                              · {item.rotation}°
                            </span>
                          ) : null}
                          {isPdf && (
                            <input
                              type="text"
                              placeholder="Tutte le pag. (es: 1-3)"
                              value={item.selectedPages === 'all' ? '' : item.selectedPages}
                              onChange={(e) => {
                                const val = e.target.value;
                                setFileItems((prev) =>
                                  prev.map((it) =>
                                    it.id === item.id ? { ...it, selectedPages: val || 'all' } : it
                                  )
                                );
                              }}
                              className="h-5 w-28 px-1.5 text-[10.5px] ui-input"
                              title="Intervallo pagine PDF (vuoto = tutte)"
                            />
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Dimensione */}
                    <div className="hidden lg:block text-xs text-[var(--text-secondary)] font-mono">
                      {formatSize(item.size)}
                    </div>

                    {/* Stato */}
                    <div className="hidden lg:flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />
                      <span>Pronto</span>
                    </div>

                    {/* Azioni riga */}
                    <div className="flex items-center justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => rotateItem(item.id)}
                        title="Ruota di 90°"
                        className="w-7 h-7 ui-btn-secondary flex items-center justify-center cursor-pointer"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveItem(item.id, 'up')}
                        disabled={realIndex <= 0}
                        title="Sposta su"
                        className="w-7 h-7 ui-btn-secondary flex items-center justify-center cursor-pointer"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveItem(item.id, 'down')}
                        disabled={realIndex === -1 || realIndex >= fileItems.length - 1}
                        title="Sposta giù"
                        className="w-7 h-7 ui-btn-secondary flex items-center justify-center cursor-pointer"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeItem(item.id)}
                        title="Rimuovi dalla coda"
                        className="w-7 h-7 ui-btn-secondary hover:text-[var(--accent)] flex items-center justify-center cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="h-[34px] px-3.5 bg-[var(--bg-surface)] border-t border-[var(--border)] flex items-center justify-between gap-3 text-[11.5px] text-[var(--text-secondary)] shrink-0">
            <span className="truncate">Usa le frecce per cambiare l&apos;ordine di unione</span>
            <span className="truncate">
              La dimensione massima dipende dalla memoria disponibile sul PC
            </span>
          </div>
        </div>
      </section>

      {/* COLONNA DESTRA: Opzioni + Pulsante principale sempre visibile */}
      <aside className="w-full md:w-[264px] lg:w-[336px] xl:w-[356px] shrink-0 h-full bg-[var(--bg-panel)] border-t md:border-t-0 md:border-l border-[var(--border)] flex flex-col min-h-0">
        <div className="h-[52px] px-4 border-b border-[var(--border)] flex items-center justify-between shrink-0">
          <span className="text-[14px] font-bold text-[var(--text-primary)]">
            Opzioni documento
          </span>
        </div>

        {/* Schede opzioni */}
        <div className="grid grid-cols-3 px-4 pt-1.5 border-b border-[var(--border)] shrink-0">
          {(
            [
              { id: 'quality', label: 'Formato' },
              { id: 'watermark', label: 'Numeri & Filigr.' },
              { id: 'security', label: 'Sicurezza' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTabSettings(tab.id)}
              className={`py-2 text-center text-xs font-semibold border-b-2 transition cursor-pointer ${
                activeTabSettings === tab.id
                  ? 'text-[var(--accent)] border-[var(--accent)]'
                  : 'text-[var(--text-secondary)] border-transparent hover:text-[var(--text-primary)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Corpo opzioni scorrevole */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-2.5 space-y-2.5">
          {/* Nome file sempre accessibile in alto */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-secondary)]">
              <label htmlFor="merge-output-name">Nome file di uscita</label>
              <span>.pdf</span>
            </div>
            <input
              id="merge-output-name"
              type="text"
              value={options.outputFileName}
              onChange={(e) =>
                setOptions((prev) => ({ ...prev, outputFileName: e.target.value }))
              }
              className="w-full h-[34px] px-2.5 text-xs ui-input"
            />
          </div>

          {activeTabSettings === 'quality' && (
            <>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[var(--text-secondary)] block">
                  Formato pagina
                </label>
                <select
                  value={options.pageSize}
                  onChange={(e) =>
                    setOptions((prev) => ({ ...prev, pageSize: e.target.value as any }))
                  }
                  className="w-full h-[34px] px-2.5 text-xs ui-input cursor-pointer"
                >
                  <option value="a4">A4 Standard (210 × 297 mm)</option>
                  <option value="letter">US Letter</option>
                  <option value="original">Dimensioni Originali</option>
                  <option value="fit-content">Adatta al contenuto</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-[var(--text-secondary)] block">
                  Orientamento
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'auto', label: 'Auto' },
                      { id: 'portrait', label: 'Verticale' },
                      { id: 'landscape', label: 'Orizzontale' },
                    ] as const
                  ).map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() =>
                        setOptions((prev) => ({ ...prev, pageOrientation: o.id }))
                      }
                      className={`h-[32px] rounded-[6px] text-xs border transition cursor-pointer ${
                        options.pageOrientation === o.id
                          ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent-text)] font-semibold'
                          : 'bg-[var(--bg-surface)] border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                      }`}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-[var(--text-secondary)] block">
                  Margini
                </span>
                <div className="grid grid-cols-4 gap-1">
                  {(
                    [
                      { id: 'none', label: 'Nessuno' },
                      { id: 'small', label: 'Piccoli' },
                      { id: 'standard', label: 'Standard' },
                      { id: 'large', label: 'Ampio' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setOptions((prev) => ({ ...prev, margins: m.id }))}
                      className={`h-[32px] rounded-[6px] text-[11.5px] border transition cursor-pointer ${
                        options.margins === m.id
                          ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent-text)] font-semibold'
                          : 'bg-[var(--bg-surface)] border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[var(--text-secondary)] block">
                  Qualità immagini incorporate
                </label>
                <select
                  value={options.quality.preset}
                  onChange={(e) => handlePresetChange(e.target.value as QualityPreset)}
                  className="w-full h-[34px] px-2.5 text-xs ui-input cursor-pointer"
                >
                  <option value="print-300">Stampa nitida (300 DPI)</option>
                  <option value="screen-150">Digitale bilanciato (150 DPI)</option>
                  <option value="compressed-72">Leggero per invio (96 DPI)</option>
                  <option value="custom">Personalizzato (DPI / JPEG)</option>
                </select>

                {options.quality.preset === 'custom' && (
                  <div className="p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] space-y-2 mt-1.5">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11.5px] text-[var(--text-secondary)]">
                        <span>Risoluzione</span>
                        <span className="font-mono font-semibold">{options.quality.dpi} DPI</span>
                      </div>
                      <input
                        type="range"
                        min="72"
                        max="600"
                        step="24"
                        value={options.quality.dpi}
                        onChange={(e) =>
                          setOptions((prev) => ({
                            ...prev,
                            quality: { ...prev.quality, dpi: Number(e.target.value) },
                          }))
                        }
                        className="w-full accent-[var(--accent)]"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11.5px] text-[var(--text-secondary)]">
                        <span>Qualità JPEG</span>
                        <span className="font-mono font-semibold">
                          {Math.round(options.quality.jpegQuality * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min="0.2"
                        max="1.0"
                        step="0.05"
                        value={options.quality.jpegQuality}
                        onChange={(e) =>
                          setOptions((prev) => ({
                            ...prev,
                            quality: { ...prev.quality, jpegQuality: Number(e.target.value) },
                          }))
                        }
                        className="w-full accent-[var(--accent)]"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] flex items-center justify-between gap-2.5">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Rimuovi metadati ed EXIF
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Azzera autore, software, GPS e date
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={options.stripMetadata}
                  onClick={() =>
                    setOptions((prev) => ({ ...prev, stripMetadata: !prev.stripMetadata }))
                  }
                  className="ui-switch"
                />
              </div>

              <div className="p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] flex items-center justify-between gap-2.5">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Protezione password AES-256
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Configurabile nella scheda Sicurezza
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={options.security.enabled}
                  onClick={() => {
                    const nextEnabled = !options.security.enabled;
                    if (convertedPdfUrl) URL.revokeObjectURL(convertedPdfUrl);
                    setConvertedPdfBlob(null);
                    setConvertedPdfUrl(null);
                    setConversionFatalError(null);
                    setOptions((prev) => ({
                      ...prev,
                      security: { ...prev.security, enabled: nextEnabled },
                    }));
                    if (nextEnabled) {
                      setActiveTabSettings('security');
                    }
                  }}
                  className="ui-switch"
                />
              </div>
            </>
          )}

          {activeTabSettings === 'watermark' && (
            <>
              {/* Numerazione Pagine */}
              <div className="p-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] space-y-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      Numerazione pagine
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Stampa numero progressivo sul PDF
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={options.pageNumber.enabled}
                    onChange={(e) =>
                      setOptions((prev) => ({
                        ...prev,
                        pageNumber: { ...prev.pageNumber, enabled: e.target.checked },
                      }))
                    }
                    className="accent-[var(--accent)] w-4 h-4 cursor-pointer"
                  />
                </div>

                {options.pageNumber.enabled && (
                  <div className="space-y-2 pt-1 border-t border-[var(--border)]">
                    <div className="space-y-1">
                      <label className="text-[11.5px] text-[var(--text-secondary)] block">
                        Stile numerazione
                      </label>
                      <select
                        value={options.pageNumber.format}
                        onChange={(e) =>
                          setOptions((prev) => ({
                            ...prev,
                            pageNumber: { ...prev.pageNumber, format: e.target.value as any },
                          }))
                        }
                        className="w-full h-8 px-2 text-xs ui-input"
                      >
                        <option value="page_of_total">Pagina X di Y</option>
                        <option value="page">Solo numero (1, 2...)</option>
                        <option value="roman">Numeri romani (I, II, III...)</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11.5px] text-[var(--text-secondary)] block">
                        Posizione
                      </label>
                      <select
                        value={options.pageNumber.position}
                        onChange={(e) =>
                          setOptions((prev) => ({
                            ...prev,
                            pageNumber: { ...prev.pageNumber, position: e.target.value as any },
                          }))
                        }
                        className="w-full h-8 px-2 text-xs ui-input"
                      >
                        <option value="bottom-center">In basso al centro</option>
                        <option value="bottom-right">In basso a destra</option>
                        <option value="bottom-left">In basso a sinistra</option>
                        <option value="top-right">In alto a destra</option>
                      </select>
                    </div>
                  </div>
                )}
              </div>

              {/* Filigrana */}
              <div className="p-3 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] space-y-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      Filigrana / Watermark
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Testo sovraimpresso sulle pagine
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={options.watermark.enabled}
                    onChange={(e) =>
                      setOptions((prev) => ({
                        ...prev,
                        watermark: { ...prev.watermark, enabled: e.target.checked },
                      }))
                    }
                    className="accent-[var(--accent)] w-4 h-4 cursor-pointer"
                  />
                </div>

                {options.watermark.enabled && (
                  <div className="space-y-2.5 pt-2 border-t border-[var(--border)]">
                    <input
                      type="text"
                      placeholder="Testo filigrana (es: BOZZA, RISERVATO)"
                      value={options.watermark.text}
                      onChange={(e) =>
                        setOptions((prev) => ({
                          ...prev,
                          watermark: { ...prev.watermark, text: e.target.value },
                        }))
                      }
                      className="w-full h-8 px-2.5 text-xs ui-input"
                    />

                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setOptions((prev) => ({
                            ...prev,
                            watermark: { ...prev.watermark, layout: 'center' },
                          }))
                        }
                        className={`h-7 rounded text-xs border cursor-pointer ${
                          options.watermark.layout === 'center'
                            ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent-text)] font-semibold'
                            : 'bg-[var(--bg-panel)] border-[var(--border)] text-[var(--text-secondary)]'
                        }`}
                      >
                        Centrata
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setOptions((prev) => ({
                            ...prev,
                            watermark: { ...prev.watermark, layout: 'tile' },
                          }))
                        }
                        className={`h-7 rounded text-xs border cursor-pointer ${
                          options.watermark.layout === 'tile'
                            ? 'bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--accent-text)] font-semibold'
                            : 'bg-[var(--bg-panel)] border-[var(--border)] text-[var(--text-secondary)]'
                        }`}
                      >
                        Ripetuta
                      </button>
                    </div>

                    <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                      <span>Colore</span>
                      <input
                        type="color"
                        value={options.watermark.color}
                        onChange={(e) =>
                          setOptions((prev) => ({
                            ...prev,
                            watermark: { ...prev.watermark, color: e.target.value },
                          }))
                        }
                        className="w-8 h-6 rounded border border-[var(--border)] cursor-pointer bg-transparent"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                        <span>Opacità</span>
                        <span className="font-mono">{Math.round(options.watermark.opacity * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min="0.05"
                        max="0.8"
                        step="0.05"
                        value={options.watermark.opacity}
                        onChange={(e) =>
                          setOptions((prev) => ({
                            ...prev,
                            watermark: { ...prev.watermark, opacity: Number(e.target.value) },
                          }))
                        }
                        className="w-full accent-[var(--accent)]"
                      />
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {activeTabSettings === 'security' && (
            <div className="space-y-3">
              <label className="flex items-center justify-between p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] cursor-pointer">
                <div>
                  <span className="text-xs font-semibold text-[var(--text-primary)] block">
                    Rimuovi metadati (Privacy)
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    Elimina autore, date, software, EXIF e GPS
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={options.stripMetadata}
                  onChange={(e) =>
                    setOptions((prev) => ({
                      ...prev,
                      stripMetadata: e.target.checked,
                    }))
                  }
                  className="accent-[var(--accent)] w-4 h-4 cursor-pointer"
                />
              </label>

              <label className="flex items-center justify-between p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] cursor-pointer">
                <div>
                  <span className="text-xs font-semibold text-[var(--text-primary)] block">
                    Protezione con Password
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    Crittografia locale AES-256 all&apos;apertura
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={options.security.enabled}
                  onChange={(e) => {
                    if (convertedPdfUrl) URL.revokeObjectURL(convertedPdfUrl);
                    setConvertedPdfBlob(null);
                    setConvertedPdfUrl(null);
                    setConversionFatalError(null);
                    setOptions((prev) => ({
                      ...prev,
                      security: { ...prev.security, enabled: e.target.checked },
                    }));
                  }}
                  className="accent-[var(--accent)] w-4 h-4 cursor-pointer"
                />
              </label>

              {options.security.enabled ? (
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
                        value={options.security.userPassword || ''}
                        onChange={(e) => {
                          if (convertedPdfUrl) URL.revokeObjectURL(convertedPdfUrl);
                          setConvertedPdfBlob(null);
                          setConvertedPdfUrl(null);
                          setConversionFatalError(null);
                          setOptions((prev) => ({
                            ...prev,
                            security: { ...prev.security, userPassword: e.target.value },
                          }));
                        }}
                        className="w-full h-[34px] pl-8 pr-2.5 text-xs ui-input"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5 pt-2 border-t border-[var(--border)]">
                    <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={options.security.allowPrinting}
                        onChange={(e) =>
                          setOptions((prev) => ({
                            ...prev,
                            security: { ...prev.security, allowPrinting: e.target.checked },
                          }))
                        }
                        className="accent-[var(--accent)]"
                      />
                      <span>Permetti stampa del documento</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={options.security.allowCopying}
                        onChange={(e) =>
                          setOptions((prev) => ({
                            ...prev,
                            security: { ...prev.security, allowCopying: e.target.checked },
                          }))
                        }
                        className="accent-[var(--accent)]"
                      />
                      <span>Permetti copia di testo e immagini</span>
                    </label>
                  </div>
                </div>
              ) : (
                <p className="text-[11.5px] text-[var(--text-muted)] px-0.5">
                  Attiva la casella per cifrare il PDF finale con algoritmo AES-256 prima del salvataggio.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Footer fisso: avanzamento, risultato e pulsante principale sempre visibile */}
        <div className="shrink-0 px-4 py-3 border-t border-[var(--border)] bg-[var(--bg-panel)] space-y-2.5">
          {isProcessing && (
            <div className="p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[var(--accent-text)] flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Elaborazione...</span>
                </span>
                <span className="font-mono font-bold text-[var(--text-primary)]">
                  {progressPercent}%
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[var(--border)] overflow-hidden">
                <div
                  className="h-full bg-[var(--accent)] transition-all duration-200"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <div className="text-[11px] text-[var(--text-muted)] truncate">{progressStatus}</div>
            </div>
          )}

          {conversionFatalError && !isProcessing && (
            <div className="p-2.5 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] text-[var(--accent-text)] text-xs flex items-start gap-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{conversionFatalError}</span>
            </div>
          )}

          {convertedPdfBlob && !isProcessing && (
            <div className="p-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-strong)] space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="truncate">
                  PDF pronto ({formatSize(convertedPdfBlob.size)})
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={handleDownload}
                  className="h-8 px-2.5 text-xs ui-btn-primary flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Scarica PDF</span>
                </button>
                <button
                  type="button"
                  onClick={handleOpenConvertedInReader}
                  className="h-8 px-2.5 text-xs ui-btn-secondary flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Apri nel Lettore</span>
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Pronti all&apos;unione</span>
            <strong className="text-[var(--text-primary)] font-semibold">
              {fileItems.length} file ·{' '}
              {options.security.enabled
                ? 'AES-256 attivo'
                : options.stripMetadata
                ? 'Metadati rimossi'
                : 'Metadati originali'}
            </strong>
          </div>

          <button
            type="button"
            onClick={handleProcess}
            disabled={fileItems.length === 0 || isProcessing}
            className="w-full h-[40px] px-4 text-[13px] ui-btn-primary flex items-center justify-center gap-2 cursor-pointer"
          >
            {isProcessing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Unione &amp; Conversione...</span>
              </>
            ) : (
              <span>Converti &amp; Unisci in PDF</span>
            )}
          </button>
        </div>
      </aside>
    </div>
  );
};

/**
 * @license
 * SPDX-License-Identifier: MIT
 */

import React, { useState, useEffect, useRef } from 'react';
import type { AppMode, ThemeMode } from './types';
import { Navbar } from './components/Navbar';
import { ConversionHub } from './components/ConversionHub';
import { PDFReaderEditor } from './components/PDFReaderEditor';
import { DocumentScanner } from './components/DocumentScanner';
import { PDFToolsHub } from './components/PDFToolsHub';
import { AIStudioPreview } from './components/AIStudioPreview';
import { ThirdPartyLicensesModal } from './components/ThirdPartyLicensesModal';
import { BookOpen } from 'lucide-react';

function resolveTheme(stored: string | null): 'dark' | 'light' {
  if (stored === 'light' || stored === 'light-modern') {
    return 'light';
  }
  return 'dark';
}

export default function App() {
  const [currentMode, setCurrentMode] = useState<AppMode>('merge-convert');
  const [currentTheme, setCurrentTheme] = useState<ThemeMode>(() => {
    const saved = typeof window !== 'undefined' ? localStorage.getItem('aontas_theme') : null;
    return resolveTheme(saved);
  });

  const resolvedTheme: 'dark' | 'light' = resolveTheme(currentTheme);
  const [isLicensesModalOpen, setIsLicensesModalOpen] = useState(false);

  // Cross-component file passing & global drop handler
  const [openedFileForReader, setOpenedFileForReader] = useState<File | null>(null);
  const [openedFileName, setOpenedFileName] = useState<string>('');
  const [fileLoadKey, setFileLoadKey] = useState<number>(0);

  // Global drag-and-drop state
  const [isGlobalDragging, setIsGlobalDragging] = useState(false);
  const dragCounter = useRef(0);

  // Persist theme & apply data-theme attribute on <html>
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme);
    localStorage.setItem('aontas_theme', resolvedTheme);
  }, [resolvedTheme]);

  // Helper to open any file directly in Reader & Editor
  const openFileInReader = (file: File, name?: string) => {
    setOpenedFileForReader(file);
    setOpenedFileName(name || file.name);
    setFileLoadKey((prev) => prev + 1);
    setCurrentMode('reader-editor');
  };

  // Global Drag & Drop: only intercept when not inside multi-file workspaces (merge-convert / scanner)
  const currentModeRef = useRef<AppMode>(currentMode);
  currentModeRef.current = currentMode;

  useEffect(() => {
    const shouldInterceptGlobalDrop = () =>
      currentModeRef.current !== 'scanner' && currentModeRef.current !== 'merge-convert';

    const handleDragEnter = (e: DragEvent) => {
      if (!shouldInterceptGlobalDrop()) return;
      if (e.dataTransfer && e.dataTransfer.types.includes('Files')) {
        e.preventDefault();
        dragCounter.current++;
        if (dragCounter.current === 1) {
          setIsGlobalDragging(true);
        }
      }
    };

    const handleDragOver = (e: DragEvent) => {
      if (!shouldInterceptGlobalDrop()) return;
      if (e.dataTransfer && e.dataTransfer.types.includes('Files')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }
    };

    const handleDragLeave = (e: DragEvent) => {
      if (!shouldInterceptGlobalDrop()) return;
      e.preventDefault();
      dragCounter.current--;
      if (dragCounter.current <= 0) {
        dragCounter.current = 0;
        setIsGlobalDragging(false);
      }
    };

    const handleDrop = (e: DragEvent) => {
      if (!shouldInterceptGlobalDrop()) return;
      e.preventDefault();
      dragCounter.current = 0;
      setIsGlobalDragging(false);

      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;

      const fileArray = Array.from(files);
      const pdfFile = fileArray.find(
        (f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf'
      );
      const targetFile = pdfFile || fileArray[0];

      if (targetFile) {
        openFileInReader(targetFile);
      }
    };

    window.addEventListener('dragenter', handleDragEnter);
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('dragleave', handleDragLeave);
    window.addEventListener('drop', handleDrop);

    return () => {
      window.removeEventListener('dragenter', handleDragEnter);
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('dragleave', handleDragLeave);
      window.removeEventListener('drop', handleDrop);
    };
  }, []);

  // Electron / Windows file association loader
  useEffect(() => {
    const loadBase64File = (base64: string, name: string) => {
      try {
        const byteCharacters = atob(base64);
        const byteNumbers = new Array(byteCharacters.length);
        for (let i = 0; i < byteCharacters.length; i++) {
          byteNumbers[i] = byteCharacters.charCodeAt(i);
        }
        const byteArray = new Uint8Array(byteNumbers);
        const blob = new Blob([byteArray], { type: 'application/pdf' });
        const file = new File([blob], name, { type: 'application/pdf' });
        openFileInReader(file, name);
      } catch (e) {
        console.error('Errore nel caricamento del file iniziale:', e);
      }
    };

    if (typeof window !== 'undefined' && (window as any).electronAPI) {
      (window as any).electronAPI.getInitialFile().then((data: any) => {
        if (data?.available && data?.base64) {
          loadBase64File(data.base64, data.fileName || 'document.pdf');
        }
      });
      (window as any).electronAPI.onFileOpened((data: any) => {
        if (data?.available && data?.base64) {
          loadBase64File(data.base64, data.fileName || 'document.pdf');
        }
      });
    }
  }, []);

  // Windows 11 Native File Handling API listener
  useEffect(() => {
    if ('launchQueue' in window && typeof (window as any).launchQueue?.setConsumer === 'function') {
      (window as any).launchQueue.setConsumer(async (launchParams: any) => {
        if (launchParams.files && launchParams.files.length > 0) {
          try {
            const fileHandle = launchParams.files[0];
            const file = await fileHandle.getFile();
            if (file) {
              openFileInReader(file);
            }
          } catch (err) {
            console.error('Errore nella lettura del file da Windows 11 LaunchQueue:', err);
          }
        }
      });
    }
  }, []);

  const handleOpenConvertedInReader = (file: File, name: string) => {
    openFileInReader(file, name);
  };

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-[var(--bg-app)] text-[var(--text-primary)] selection:bg-[var(--accent)] selection:text-white">
      {/* Barra laterale desktop */}
      <Navbar
        currentMode={currentMode}
        onSelectMode={(mode) => setCurrentMode(mode)}
        resolvedTheme={resolvedTheme}
        onSetTheme={(t) => setCurrentTheme(t)}
        onOpenLicenses={() => setIsLicensesModalOpen(true)}
      />

      {/* Area di lavoro principale subito visibile (Unisci e Scansiona restano in memoria cambiando scheda) */}
      <main className="flex-1 min-w-0 h-full overflow-hidden flex flex-col">
        <div
          data-active-view={currentMode === 'merge-convert' ? 'true' : 'false'}
          className={
            currentMode === 'merge-convert'
              ? 'flex-1 min-h-0 w-full flex flex-col overflow-hidden'
              : 'hidden'
          }
        >
          <ConversionHub onOpenInReader={handleOpenConvertedInReader} />
        </div>

        {currentMode === 'reader-editor' && (
          <div
            data-active-view="true"
            className="flex-1 min-h-0 w-full flex flex-col overflow-hidden"
          >
            <PDFReaderEditor
              key={`reader-view-${fileLoadKey}`}
              initialFile={openedFileForReader}
              initialFileName={openedFileName}
              onClearInitialFile={() => setOpenedFileForReader(null)}
            />
          </div>
        )}

        <div
          data-active-view={currentMode === 'scanner' ? 'true' : 'false'}
          className={
            currentMode === 'scanner'
              ? 'flex-1 min-h-0 w-full flex flex-col overflow-hidden'
              : 'hidden'
          }
        >
          <DocumentScanner onOpenInReader={handleOpenConvertedInReader} />
        </div>

        {currentMode === 'ai-preview' && (
          <div
            data-active-view="true"
            className="flex-1 min-h-0 w-full flex flex-col overflow-hidden"
          >
            <AIStudioPreview onOpenInReader={handleOpenConvertedInReader} />
          </div>
        )}

        {currentMode === 'tools' && (
          <div
            data-active-view="true"
            className="flex-1 min-h-0 w-full flex flex-col overflow-hidden"
          >
            <PDFToolsHub />
          </div>
        )}
      </main>

      {/* Modale Licenze & Privacy */}
      <ThirdPartyLicensesModal
        isOpen={isLicensesModalOpen}
        onClose={() => setIsLicensesModalOpen(false)}
      />

      {/* Overlay rilascio rapido PDF per il Lettore */}
      {isGlobalDragging && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-6 pointer-events-auto"
          style={{ backgroundColor: 'var(--overlay-bg)' }}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'copy';
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            dragCounter.current = 0;
            setIsGlobalDragging(false);

            const files = e.dataTransfer?.files;
            if (!files || files.length === 0) return;

            const fileArray = Array.from(files);
            const pdfFile = fileArray.find(
              (f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf'
            );
            const targetFile = pdfFile || fileArray[0];

            if (targetFile) {
              openFileInReader(targetFile);
            }
          }}
        >
          <div className="w-full max-w-lg p-8 rounded-lg border-2 border-dashed border-[var(--accent)] bg-[var(--bg-panel)] text-center flex flex-col items-center justify-center space-y-3">
            <div className="w-12 h-12 rounded-[6px] bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] flex items-center justify-center text-[var(--accent)]">
              <BookOpen className="w-6 h-6" />
            </div>
            <h2 className="text-lg font-bold text-[var(--text-primary)]">
              Rilascia il file PDF per aprirlo nel Lettore
            </h2>
            <p className="text-xs text-[var(--text-secondary)] max-w-sm">
              Apertura immediata in modalità Lettore &amp; Modificatore per lettura, annotazioni, firme e oscuramento.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

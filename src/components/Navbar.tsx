import React from 'react';
import type { AppMode } from '../types';
import {
  FilePlus2,
  BookOpen,
  ScanLine,
  Printer,
  Wrench,
} from 'lucide-react';

interface NavbarProps {
  currentMode: AppMode;
  onSelectMode: (mode: AppMode) => void;
  resolvedTheme: 'dark' | 'light';
  onSetTheme: (theme: 'dark' | 'light') => void;
  onOpenLicenses: () => void;
}

const NAV_ITEMS: { mode: AppMode; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { mode: 'merge-convert', label: 'Unisci', icon: FilePlus2 },
  { mode: 'reader-editor', label: 'Lettore', icon: BookOpen },
  { mode: 'scanner', label: 'Scansiona', icon: ScanLine },
  { mode: 'ai-preview', label: 'Anteprima', icon: Printer },
  { mode: 'tools', label: 'Strumenti', icon: Wrench },
];

export const Navbar: React.FC<NavbarProps> = ({
  currentMode,
  onSelectMode,
  resolvedTheme,
  onSetTheme,
  onOpenLicenses,
}) => {
  return (
    <aside
      className="w-[156px] md:w-[168px] lg:w-[216px] shrink-0 h-full bg-[var(--bg-sidebar)] border-r border-[var(--border)] flex flex-col justify-between select-none"
      aria-label="Barra laterale principale"
    >
      {/* Brand + Navigazione */}
      <div className="min-h-0 flex-1 flex flex-col">
        <div
          onClick={() => onSelectMode('merge-convert')}
          className="h-[52px] px-3.5 border-b border-[var(--border)] flex items-center gap-2.5 cursor-pointer shrink-0"
        >
          <div className="w-7 h-7 rounded-[6px] bg-[var(--accent)] text-[var(--accent-fg)] font-bold text-[15px] flex items-center justify-center shrink-0">
            A
          </div>
          <div className="font-bold text-[15px] tracking-tight text-[var(--text-primary)] truncate">
            Aontas<span className="text-[var(--accent)]">PDF</span>
          </div>
        </div>

        <nav className="flex-1 min-h-0 overflow-y-auto px-2.5 py-3 space-y-1">
          <div className="px-2.5 pb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Strumenti di lavoro
          </div>

          {NAV_ITEMS.map(({ mode, label, icon: Icon }) => {
            const isActive = currentMode === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => onSelectMode(mode)}
                className={`w-full h-[36px] px-2.5 rounded-[6px] flex items-center gap-2.5 text-[13px] border transition cursor-pointer ${
                  isActive
                    ? 'bg-[var(--accent-soft)] border-[var(--accent-soft-border)] text-[var(--accent-text)] font-semibold'
                    : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] font-medium'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Selettore Tema + Licenze & Privacy + Crediti */}
      <div className="shrink-0 p-2.5 border-t border-[var(--border)] space-y-2.5">
        <div
          className="grid grid-cols-2 p-0.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border)] gap-0.5"
          role="group"
          aria-label="Tema interfaccia"
        >
          <button
            type="button"
            onClick={() => onSetTheme('light')}
            className={`h-7 rounded-[4px] text-xs transition cursor-pointer ${
              resolvedTheme === 'light'
                ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] border border-[var(--border-strong)] font-semibold'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium border border-transparent'
            }`}
          >
            Chiaro
          </button>
          <button
            type="button"
            onClick={() => onSetTheme('dark')}
            className={`h-7 rounded-[4px] text-xs transition cursor-pointer ${
              resolvedTheme === 'dark'
                ? 'bg-[var(--bg-panel)] text-[var(--text-primary)] border border-[var(--border-strong)] font-semibold'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium border border-transparent'
            }`}
          >
            Scuro
          </button>
        </div>

        <div className="px-0.5 flex items-center justify-between">
          <button
            type="button"
            onClick={onOpenLicenses}
            className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition cursor-pointer"
          >
            Licenze &amp; Privacy
          </button>
        </div>

        <div className="pt-2 border-t border-[var(--border)] px-0.5 flex flex-col gap-0.5">
          <span className="text-[11px] font-semibold text-[var(--text-muted)]">Crediti</span>
          <span className="text-[11px] font-medium text-[var(--text-secondary)]">
            VS2-byte &amp; G.P
          </span>
        </div>
      </div>
    </aside>
  );
};

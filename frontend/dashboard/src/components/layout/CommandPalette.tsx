import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, Search, Terminal, X } from 'lucide-react';
import { filterTerminalCommands, type TerminalCommand } from '../../lib/terminal_workspace';
import { cn } from '../../lib/utils';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onSelect: (command: TerminalCommand) => void;
}

const DOMAIN_BADGE_STYLES: Record<string, string> = {
  OHLCV: 'border-[var(--color-brand-cyan)]/50 text-[var(--color-brand-cyan)] bg-[var(--color-brand-cyan)]/10',
  Options: 'border-[var(--color-brand-violet)]/50 text-indigo-300 bg-[var(--color-brand-violet)]/10',
  Polymarket: 'border-[var(--color-brand-amber)]/50 text-[var(--color-brand-amber)] bg-[var(--color-brand-amber)]/10',
  Bots: 'border-[var(--color-brand-green)]/50 text-[var(--color-brand-green)] bg-[var(--color-brand-green)]/10',
  Quant: 'border-sky-500/50 text-sky-300 bg-sky-500/10',
  Ops: 'border-slate-500/50 text-slate-300 bg-slate-500/10',
  Layout: 'border-pink-500/50 text-pink-300 bg-pink-500/10',
};

// Terminal command palette modal driven by `Ctrl+K` / `Cmd+K`.
// Provides instant substring filtering, keyboard arrow navigation, and Enter execution across TUI-aligned workspace/panel actions.
// Without a unified palette, operators must scan 11 tabs and sub-panels manually instead of jumping directly by market domain or CLI command.
export function CommandPalette({ open, onClose, onSelect }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => filterTerminalCommands(query), [query]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (activeIndex >= filtered.length) {
      setActiveIndex(Math.max(0, filtered.length - 1));
    }
  }, [filtered.length, activeIndex]);

  if (!open) return null;

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0));
      return;
    }
    if (e.key === 'Enter' && filtered[activeIndex]) {
      e.preventDefault();
      onSelect(filtered[activeIndex]);
      onClose();
    }
  }

  return (
    <div
      className="fixed inset-0 z-[2000] flex items-start justify-center bg-black/70 px-3 pt-16 sm:pt-20"
      data-command-palette="open"
      onClick={onClose}
      onKeyDown={handleKeyDown}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Terminal command palette"
        className="w-full max-w-2xl bg-[var(--bg-secondary)] border border-[var(--border-focus)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-tertiary)]">
          <Search className="w-4 h-4 text-[var(--color-brand-cyan)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Jump to workspace, panel, market domain (OHLCV, Options, Polymarket), or sv command..."
            aria-label="Search terminal commands"
            className="flex-1 min-w-0 bg-transparent text-xs font-mono text-[var(--text-main)] placeholder:text-[var(--text-faint)] focus:outline-none min-h-[28px]"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="min-h-[28px] min-w-[28px] px-1.5 flex items-center justify-center border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-secondary)] focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div
          role="listbox"
          aria-label="Matching terminal commands"
          className="max-h-[58vh] overflow-y-auto divide-y divide-[var(--border-subtle)]"
        >
          {filtered.length === 0 ? (
            <div className="px-4 py-6 text-center font-mono text-xs text-[var(--text-muted)]">
              No matching commands for &ldquo;{query}&rdquo;. Try OHLCV, Options, Polymarket, Bot, Quant, or Split.
            </div>
          ) : (
            filtered.map((cmd, idx) => {
              const selected = idx === activeIndex;
              const badgeStyle = DOMAIN_BADGE_STYLES[cmd.domain] || DOMAIN_BADGE_STYLES.Ops;
              return (
                <button
                  key={cmd.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-command-id={cmd.id}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    onSelect(cmd);
                    onClose();
                  }}
                  className={cn(
                    'w-full min-h-[36px] px-3 py-2 flex items-center justify-between gap-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]',
                    selected
                      ? 'bg-[var(--bg-tertiary)] text-[var(--text-main)] border-l-2 border-l-[var(--color-brand-cyan)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-tertiary)]/60 border-l-2 border-l-transparent',
                  )}
                >
                  <div className="min-w-0 flex items-center gap-2.5">
                    <span className={cn('px-1.5 py-0.5 border font-mono text-[10px] uppercase tracking-wider shrink-0', badgeStyle)}>
                      {cmd.domain}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[var(--text-main)] truncate">{cmd.title}</div>
                      <div className="text-[10px] font-mono text-[var(--text-faint)] truncate">{cmd.category}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 bg-[var(--bg-primary)] border border-[var(--border-subtle)] font-mono text-[10px] text-[var(--text-muted)]">
                      <Terminal className="w-3 h-3 opacity-70" />
                      {cmd.cliHint}
                    </span>
                    {selected && <CornerDownLeft className="w-3.5 h-3.5 text-[var(--color-brand-cyan)]" />}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="px-3 py-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-primary)] flex items-center justify-between text-[10px] font-mono text-[var(--text-faint)]">
          <span>↑/↓ navigate · Enter execute · Esc close</span>
          <span>{filtered.length} commands</span>
        </div>
      </div>
    </div>
  );
}

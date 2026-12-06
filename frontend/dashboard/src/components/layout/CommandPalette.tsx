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
  OHLCV: 'border-[var(--color-brand-cyan)]/60 text-[var(--color-brand-cyan)] bg-[var(--color-brand-cyan)]/10',
  Options: 'border-[var(--color-brand-violet)]/60 text-indigo-300 bg-[var(--color-brand-violet)]/10',
  Polymarket: 'border-[var(--color-brand-amber)]/60 text-[var(--color-brand-amber)] bg-[var(--color-brand-amber)]/10',
  Bots: 'border-[var(--color-brand-green)]/60 text-[var(--color-brand-green)] bg-[var(--color-brand-green)]/10',
  Quant: 'border-sky-500/60 text-sky-300 bg-sky-500/10',
  Ops: 'border-slate-400/60 text-slate-200 bg-slate-500/15',
  Layout: 'border-pink-400/60 text-pink-300 bg-pink-500/10',
};

const LISTBOX_ID = 'terminal-command-palette-listbox';

// Accessible terminal command palette modal driven by `Ctrl+K` / `Cmd+K`.
// Implements combobox + `aria-activedescendant`, active-row `scrollIntoView`, a Tab focus trap, and focus restoration to the invoking element on close.
// Without focus trapping, active-descendant wiring, and scroll syncing, keyboard and screen-reader users lose selection off-screen or escape behind the modal.
export function CommandPalette({ open, onClose, onSelect }: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const filtered = useMemo(() => filterTerminalCommands(query), [query]);

  useEffect(() => {
    if (!open) return;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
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

  useEffect(() => {
    if (!open) return;
    const activeEl = optionRefs.current[activeIndex];
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeIndex, filtered.length]);

  function closeAndRestoreFocus() {
    onClose();
    const target = restoreFocusRef.current;
    restoreFocusRef.current = null;
    if (target && target.isConnected) {
      requestAnimationFrame(() => target.focus());
    }
  }

  if (!open) return null;

  const activeCommand = filtered[activeIndex] ?? null;
  const activeOptionId = activeCommand ? `cmd-opt-${activeCommand.id}` : undefined;

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeAndRestoreFocus();
      return;
    }
    if (e.key === 'Tab' && dialogRef.current) {
      const focusables = [...dialogRef.current.querySelectorAll<HTMLElement>(
        'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )];
      if (focusables.length > 0) {
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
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
    if (e.key === 'Enter' && activeCommand) {
      e.preventDefault();
      onSelect(activeCommand);
      onClose();
    }
  }

  return (
    <div
      className="fixed inset-0 z-[2000] flex items-start justify-center bg-black/75 px-3 pt-16 sm:pt-20"
      data-command-palette="open"
      onClick={closeAndRestoreFocus}
      onKeyDown={handleKeyDown}
    >
      <div
        ref={dialogRef}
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
            role="combobox"
            aria-expanded="true"
            aria-controls={LISTBOX_ID}
            aria-autocomplete="list"
            aria-activedescendant={activeOptionId}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Jump to view, market, or sv command…"
            aria-label="Search terminal commands"
            className="flex-1 min-w-0 bg-transparent text-xs font-mono text-[var(--text-main)] placeholder:text-[var(--text-faint)] focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)] focus-visible:-outline-offset-2 min-h-[28px]"
          />
          <button
            type="button"
            onClick={closeAndRestoreFocus}
            aria-label="Close command palette"
            className="min-h-[28px] min-w-[28px] px-1.5 flex items-center justify-center border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-secondary)] focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div
          id={LISTBOX_ID}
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
                  id={`cmd-opt-${cmd.id}`}
                  ref={(el) => {
                    optionRefs.current[idx] = el;
                  }}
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
                      <Terminal className="w-3 h-3" />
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

import React, { useEffect, useRef, useState } from 'react';
import { Columns2, ShieldAlert, X } from 'lucide-react';
import type { TabId } from '../../types';
import {
  clampSplitRatio,
  DOCKABLE_SECONDARY_TABS,
  MARKET_SCOPES,
  type MarketScope,
} from '../../lib/terminal_workspace';
import { cn } from '../../lib/utils';

interface SplitWorkspaceProps {
  activeTab: TabId;
  splitEnabled: boolean;
  splitRatio: number;
  secondaryTab: TabId;
  marketScope: MarketScope;
  onMarketScopeChange: (scope: MarketScope) => void;
  onSplitRatioChange: (ratio: number) => void;
  onSecondaryTabChange: (tab: TabId) => void;
  onCloseSplit: () => void;
  renderPanel: (tab: TabId) => React.ReactNode;
}

const CONTEXT_STRIP_TABS = new Set<TabId>(['overview', 'market_intel', 'sigma_band', 'bot']);

// Persistent resizable 2-pane split canvas + Multi-Market Context Strip.
// Uses CSS flex (never `.grid` above primary panel content) with pointer-drag resizing at >=1024px and automatic single-pane fallback at <1024px.
// Without the >=1024px gate and flex wrapper, narrow viewports (360/740/768px) would overflow horizontally and `main .grid` overview assertions would break.
export function SplitWorkspace({
  activeTab,
  splitEnabled,
  splitRatio,
  secondaryTab,
  marketScope,
  onMarketScopeChange,
  onSplitRatioChange,
  onSecondaryTabChange,
  onCloseSplit,
  renderPanel,
}: SplitWorkspaceProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const showSplit = splitEnabled && isDesktop;
  const showContextStrip = CONTEXT_STRIP_TABS.has(activeTab);
  const activeScopeSpec = MARKET_SCOPES.find((s) => s.id === marketScope) ?? MARKET_SCOPES[0];

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!containerRef.current) return;
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    setDragging(true);

    const onMove = (moveEvent: PointerEvent) => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const nextRatio = clampSplitRatio((moveEvent.clientX - rect.left) / rect.width);
      onSplitRatioChange(nextRatio);
    };

    const onUp = () => {
      setDragging(false);
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
    };

    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  }

  function handleSeparatorKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onSplitRatioChange(clampSplitRatio(splitRatio - 0.05));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onSplitRatioChange(clampSplitRatio(splitRatio + 0.05));
    }
  }

  const effectiveSecondaryTab: TabId = secondaryTab === activeTab
    ? (activeTab === 'signals' ? 'sigma_band' : 'signals')
    : secondaryTab;

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
      {showContextStrip && (
        <div
          data-market-context-strip="true"
          className="px-3 py-1 bg-[var(--bg-secondary)] border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 shrink-0 min-w-0"
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-faint)] mr-1">
              Desk:
            </span>
            {MARKET_SCOPES.map((scope) => {
              const selected = scope.id === marketScope;
              return (
                <button
                  key={scope.id}
                  type="button"
                  aria-pressed={selected}
                  data-market-scope={scope.id}
                  onClick={() => onMarketScopeChange(scope.id)}
                  className={cn(
                    'min-h-[28px] px-2 font-mono text-[11px] uppercase tracking-wider border transition-colors focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]',
                    selected
                      ? 'border-[var(--color-brand-cyan)] text-[var(--color-brand-cyan)] bg-[var(--color-brand-cyan)]/10 font-semibold'
                      : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)]',
                  )}
                >
                  {scope.label}
                </button>
              );
            })}
            <span className="hidden xl:inline font-mono text-[11px] text-[var(--text-muted)] truncate ml-2">
              {activeScopeSpec.summary}
            </span>
          </div>
          <div className="hidden md:inline-flex items-center gap-1.5 px-2 py-0.5 border border-[var(--color-brand-amber)]/40 bg-[var(--color-brand-amber)]/10 text-[var(--color-brand-amber)] font-mono text-[10px] tracking-wider uppercase shrink-0">
            <ShieldAlert className="w-3 h-3" />
            <span>LIVE_TRADING=false -&gt; PAPER ONLY</span>
          </div>
        </div>
      )}

      <div
        ref={containerRef}
        data-split-workspace={showSplit ? 'split' : 'single'}
        className="flex-1 min-w-0 min-h-0 flex overflow-hidden"
      >
        <div
          data-terminal-pane="primary"
          className="min-w-0 min-h-0 flex flex-col overflow-y-auto overflow-x-hidden"
          style={showSplit ? { width: `${(splitRatio * 100).toFixed(1)}%`, flexBasis: `${(splitRatio * 100).toFixed(1)}%`, flexGrow: 0, flexShrink: 0 } : { flex: '1 1 0%' }}
        >
          {renderPanel(activeTab)}
        </div>

        {showSplit && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize primary and secondary terminal panes"
              aria-valuemin={35}
              aria-valuemax={75}
              aria-valuenow={Math.round(splitRatio * 100)}
              tabIndex={0}
              onPointerDown={handlePointerDown}
              onKeyDown={handleSeparatorKeyDown}
              className={cn(
                'w-1.5 shrink-0 cursor-col-resize border-x border-[var(--border-subtle)] transition-colors focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]',
                dragging
                  ? 'bg-[var(--color-brand-cyan)]/50'
                  : 'bg-[var(--bg-secondary)] hover:bg-[var(--color-brand-cyan)]/30',
              )}
              title="Drag or use Left/Right arrows to resize panes"
            />

            <section
              data-terminal-pane="secondary"
              aria-label="Secondary docked panel"
              className="min-w-0 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-primary)]"
              style={{ flex: '1 1 0%' }}
            >
              <div className="px-2.5 py-1 bg-[var(--bg-secondary)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <Columns2 className="w-3.5 h-3.5 text-[var(--color-brand-cyan)] shrink-0" />
                  <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-faint)] shrink-0">
                    Dock
                  </span>
                  <select
                    aria-label="Secondary dock panel"
                    value={effectiveSecondaryTab}
                    onChange={(e) => onSecondaryTabChange(e.target.value as TabId)}
                    className="min-h-[28px] px-2 bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-xs font-mono text-[var(--text-main)] focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]"
                  >
                    {DOCKABLE_SECONDARY_TABS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={onCloseSplit}
                  aria-label="Close split pane"
                  className="min-h-[28px] px-2 flex items-center gap-1 border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)] focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]"
                >
                  <X className="w-3 h-3" />
                  <span>Close</span>
                </button>
              </div>
              <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-y-auto overflow-x-hidden">
                {renderPanel(effectiveSecondaryTab)}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}

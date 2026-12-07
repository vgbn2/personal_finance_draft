import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  createDockview,
  type DockviewApi,
  type IContentRenderer,
  type SerializedDockview,
} from 'dockview';
import { Columns2, X } from 'lucide-react';
import type { TabId } from '../../types';
import {
  clampSplitRatio,
  DOCKABLE_SECONDARY_TABS,
  DOCKVIEW_LAYOUT_STORAGE_KEY,
  getWorkspacePreset,
  MARKET_SCOPES,
  TAB_REGISTRY,
  type MarketScope,
  type WorkspaceId,
} from '../../lib/terminal_workspace';
import { cn } from '../../lib/utils';

interface SplitWorkspaceProps {
  activeTab: TabId;
  activeWorkspace: WorkspaceId;
  showSplit: boolean;
  splitRatio: number;
  secondaryTab: TabId;
  marketScope: MarketScope;
  onMarketScopeChange: (scope: MarketScope) => void;
  onSplitRatioCommit: (ratio: number) => void;
  onSecondaryTabChange: (tab: TabId) => void;
  onCloseSplit: () => void;
  renderPanel: (tab: TabId) => React.ReactNode;
}

interface PortalSlot {
  id: string;
  tab: TabId;
  element: HTMLElement;
}

const CONTEXT_STRIP_TABS = new Set<TabId>(['overview', 'market_intel', 'sigma_band', 'bot']);

function tabTitle(tab: TabId): string {
  const entry = TAB_REGISTRY.find((t) => t.id === tab);
  return entry ? `[${entry.number}] ${entry.label}` : tab;
}

// What: Safe Dockview JSON layout restorer with structural validation and fallback.
// Does: Reads `DOCKVIEW_LAYOUT_STORAGE_KEY` from localStorage, validates its shape, invokes `api.fromJSON()`, and verifies the `'primary'` panel exists.
// Why: Corrupt, truncated, or schema-mismatched storage JSON would otherwise throw on boot or leave an empty Dockview shell with no primary pane.
function restoreDockviewLayout(api: DockviewApi): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  const raw = window.localStorage.getItem(DOCKVIEW_LAYOUT_STORAGE_KEY);
  if (!raw) return false;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !('grid' in parsed) ||
      !('panels' in parsed) ||
      typeof (parsed as SerializedDockview).grid !== 'object' ||
      typeof (parsed as SerializedDockview).panels !== 'object'
    ) {
      window.localStorage.removeItem(DOCKVIEW_LAYOUT_STORAGE_KEY);
      return false;
    }

    api.fromJSON(parsed as SerializedDockview);
    if (!api.getPanel('primary')) {
      api.clear();
      window.localStorage.removeItem(DOCKVIEW_LAYOUT_STORAGE_KEY);
      return false;
    }
    return true;
  } catch {
    try {
      api.clear();
      window.localStorage.removeItem(DOCKVIEW_LAYOUT_STORAGE_KEY);
    } catch {
      // Ignore storage or clear errors during fallback recovery.
    }
    return false;
  }
}

// What: Docking workspace powered by TradingView-style dockview with React 19 createPortal panel rendering.
// Does: Hosts primary and optional split secondary panels inside dockview tab groups, persists layout JSON, and renders the Multi-Market Context Strip.
// Why: Replaces the custom 2-pane splitter with a true drag-and-drop docking engine while keeping all React panel state and test hooks intact.
export function SplitWorkspace({
  activeTab,
  activeWorkspace,
  showSplit,
  splitRatio,
  secondaryTab,
  marketScope,
  onMarketScopeChange,
  onSplitRatioCommit,
  onSecondaryTabChange,
  onCloseSplit,
  renderPanel,
}: SplitWorkspaceProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<DockviewApi | null>(null);
  const [portals, setPortals] = useState<PortalSlot[]>([]);
  const [dockReady, setDockReady] = useState(false);

  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const showSplitRef = useRef(showSplit);
  showSplitRef.current = showSplit;
  const splitRatioRef = useRef(splitRatio);
  splitRatioRef.current = splitRatio;
  const onSplitRatioCommitRef = useRef(onSplitRatioCommit);
  onSplitRatioCommitRef.current = onSplitRatioCommit;
  const onCloseSplitRef = useRef(onCloseSplit);
  onCloseSplitRef.current = onCloseSplit;
  const programmaticRemoveRef = useRef(false);
  const sashDragActiveRef = useRef(false);

  const showContextStrip = CONTEXT_STRIP_TABS.has(activeTab);
  const activeScopeSpec = MARKET_SCOPES.find((s) => s.id === marketScope) ?? MARKET_SCOPES[0];
  const wsPreset = getWorkspacePreset(activeWorkspace);

  const effectiveSecondaryTab: TabId = useMemo(
    () =>
      secondaryTab === activeTab
        ? activeTab === 'signals'
          ? 'sigma_band'
          : 'signals'
        : secondaryTab,
    [secondaryTab, activeTab],
  );

  // Initialize dockview instance once on mount and clean up on unmount.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const api = createDockview(host, {
      className: 'dockview-theme-sovereign',
      createComponent: (options): IContentRenderer => {
        const el = document.createElement('div');
        el.className = 'terminal-pane h-full w-full min-w-0 min-h-0 flex flex-col overflow-y-auto overflow-x-hidden bg-[var(--bg-primary)]';
        el.setAttribute('data-terminal-pane', options.id);

        return {
          element: el,
          init: (params) => {
            const tab = (params.params?.tab as TabId) || activeTab;
            setPortals((prev) => {
              const filtered = prev.filter((p) => p.id !== options.id);
              return [...filtered, { id: options.id, tab, element: el }];
            });
          },
          update: (params) => {
            const tab = params.params?.tab as TabId | undefined;
            if (!tab) return;
            setPortals((prev) =>
              prev.map((p) => (p.id === options.id ? { ...p, tab } : p)),
            );
          },
          dispose: () => {
            setPortals((prev) => prev.filter((p) => p.id !== options.id));
          },
        };
      },
    });

    apiRef.current = api;
    if (host.clientWidth > 0 && host.clientHeight > 0) {
      api.layout(host.clientWidth, host.clientHeight);
    }
    restoreDockviewLayout(api);
    setDockReady(true);

    const commitCurrentSplitRatio = () => {
      const primaryGroup = api.getPanel('primary')?.group;
      const secondaryGroup = api.getPanel('secondary')?.group;
      const totalWidth = api.width || host.clientWidth || 0;
      if (
        primaryGroup &&
        secondaryGroup &&
        primaryGroup.id !== secondaryGroup.id &&
        totalWidth > 0 &&
        primaryGroup.api.width > 0 &&
        secondaryGroup.api.width > 0
      ) {
        const clamped = clampSplitRatio(primaryGroup.api.width / totalWidth);
        if (Math.abs(clamped - splitRatioRef.current) >= 0.005) {
          onSplitRatioCommitRef.current(clamped);
        }
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.dv-sash')) {
        sashDragActiveRef.current = true;
      }
    };

    const handlePointerUp = () => {
      if (!sashDragActiveRef.current) return;
      sashDragActiveRef.current = false;
      commitCurrentSplitRatio();
    };

    host.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);

    // What: Layout persistence and sash-resize ratio commit listener.
    // Does: Saves serialized Dockview JSON to localStorage and commits clamped primary-to-total width ratio when an active `.dv-sash` drag changes split geometry.
    // Why: Gating ratio commits on `.dv-sash` pointer interaction prevents viewport transitions (such as 768px -> 1440px) or programmatic panel additions from overwriting persisted workspace/ratio state.
    const layoutDisposable = api.onDidLayoutChange(() => {
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(DOCKVIEW_LAYOUT_STORAGE_KEY, JSON.stringify(api.toJSON()));
        }
      } catch {
        // Ignore storage quota errors.
      }

      if (sashDragActiveRef.current) {
        commitCurrentSplitRatio();
      }
    });

    // What: Dockview panel removal synchronization and empty-shell guard.
    // Does: Syncs `splitEnabled` via `onCloseSplit` when the user closes `'secondary'`, and restores `'primary'` if `'primary'` is closed.
    // Why: Closing Dockview tabs directly via the tab `x` button would otherwise desync `StatusFooter` split state or leave an empty workspace shell.
    const removeDisposable = api.onDidRemovePanel((panel) => {
      if (programmaticRemoveRef.current) return;

      if (panel.id === 'secondary') {
        if (showSplitRef.current) {
          onCloseSplitRef.current();
        }
        return;
      }

      if (panel.id === 'primary' || api.panels.length === 0) {
        queueMicrotask(() => {
          const currentApi = apiRef.current;
          if (!currentApi || currentApi.getPanel('primary')) return;
          const tab = activeTabRef.current;
          const hasSecondary = Boolean(currentApi.getPanel('secondary'));
          currentApi.addPanel({
            id: 'primary',
            component: 'sovereign-panel',
            title: tabTitle(tab),
            params: { tab },
            ...(hasSecondary ? { position: { referencePanel: 'secondary', direction: 'left' } } : {}),
          });
        });
      }
    });

    const resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        api.layout(rect.width, rect.height);
      }
    });
    resizeObserver.observe(host);

    return () => {
      host.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      resizeObserver.disconnect();
      removeDisposable.dispose();
      layoutDisposable.dispose();
      api.dispose();
      apiRef.current = null;
      setDockReady(false);
    };
  }, []);

  // Sync primary and split secondary panels into dockview whenever activeTab, showSplit, or effectiveSecondaryTab changes.
  useEffect(() => {
    const api = apiRef.current;
    if (!api || !dockReady) return;

    const primaryPanel = api.getPanel('primary');
    if (!primaryPanel) {
      api.addPanel({
        id: 'primary',
        component: 'sovereign-panel',
        title: tabTitle(activeTab),
        params: { tab: activeTab },
      });
    } else {
      primaryPanel.api.setTitle(tabTitle(activeTab));
      primaryPanel.api.updateParameters({ tab: activeTab });
      setPortals((prev) =>
        prev.map((p) => (p.id === 'primary' ? { ...p, tab: activeTab } : p)),
      );
    }

    const secondaryPanel = api.getPanel('secondary');
    if (showSplit) {
      if (!secondaryPanel) {
        api.addPanel({
          id: 'secondary',
          component: 'sovereign-panel',
          title: tabTitle(effectiveSecondaryTab),
          params: { tab: effectiveSecondaryTab },
          position: { referencePanel: 'primary', direction: 'right' },
        });
        const hostWidth = hostRef.current?.clientWidth ?? 0;
        const pGroup = api.getPanel('primary')?.group;
        if (hostWidth > 0 && pGroup) {
          pGroup.api.setSize({ width: Math.round(hostWidth * splitRatio) });
        }
      } else {
        secondaryPanel.api.setTitle(tabTitle(effectiveSecondaryTab));
        secondaryPanel.api.updateParameters({ tab: effectiveSecondaryTab });
        setPortals((prev) =>
          prev.map((p) => (p.id === 'secondary' ? { ...p, tab: effectiveSecondaryTab } : p)),
        );
      }
    } else if (secondaryPanel) {
      programmaticRemoveRef.current = true;
      try {
        api.removePanel(secondaryPanel);
      } finally {
        programmaticRemoveRef.current = false;
      }
    }
  }, [dockReady, activeTab, showSplit, effectiveSecondaryTab, splitRatio]);

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
      {showContextStrip && (
        <div
          data-market-context-strip="true"
          className="px-3 py-1 bg-[var(--bg-secondary)] border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 shrink-0 min-w-0"
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-faint)] mr-1">
              {wsPreset.label}:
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
                    'min-h-[28px] px-2 font-mono text-[11px] uppercase tracking-wider border transition-colors cursor-pointer',
                    selected
                      ? 'border-[var(--color-brand-cyan)] text-[var(--color-brand-cyan)] bg-[var(--color-brand-cyan)]/10 font-semibold'
                      : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)]',
                  )}
                >
                  {scope.label}
                </button>
              );
            })}
            <span className="hidden lg:inline font-mono text-[11px] text-[var(--text-muted)] truncate ml-2">
              {activeScopeSpec.summary}
            </span>
          </div>

          {showSplit && (
            <div className="flex items-center gap-2 shrink-0">
              <Columns2 className="w-3.5 h-3.5 text-[var(--color-brand-cyan)] shrink-0" />
              <select
                aria-label="Secondary dock panel"
                value={effectiveSecondaryTab}
                onChange={(e) => onSecondaryTabChange(e.target.value as TabId)}
                className="min-h-[26px] px-2 bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-xs font-mono text-[var(--text-main)]"
              >
                {DOCKABLE_SECONDARY_TABS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={onCloseSplit}
                aria-label="Close split pane"
                className="min-h-[26px] px-2 flex items-center gap-1 border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)] cursor-pointer"
              >
                <X className="w-3 h-3" />
                <span>Close</span>
              </button>
            </div>
          )}
        </div>
      )}

      {!showContextStrip && showSplit && (
        <div className="px-3 py-1 bg-[var(--bg-secondary)] border-b border-[var(--border-subtle)] flex items-center justify-end gap-2 shrink-0">
          <Columns2 className="w-3.5 h-3.5 text-[var(--color-brand-cyan)] shrink-0" />
          <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-faint)]">
            Dock
          </span>
          <select
            aria-label="Secondary dock panel"
            value={effectiveSecondaryTab}
            onChange={(e) => onSecondaryTabChange(e.target.value as TabId)}
            className="min-h-[26px] px-2 bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] text-xs font-mono text-[var(--text-main)]"
          >
            {DOCKABLE_SECONDARY_TABS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={onCloseSplit}
            aria-label="Close split pane"
            className="min-h-[26px] px-2 flex items-center gap-1 border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)] cursor-pointer"
          >
            <X className="w-3 h-3" />
            <span>Close</span>
          </button>
        </div>
      )}

      <div
        ref={hostRef}
        data-dockview-workspace="true"
        data-split-workspace={showSplit ? 'split' : 'single'}
        className="flex-1 min-w-0 min-h-0 w-full h-full overflow-hidden"
      />

      {portals.map((slot) =>
        createPortal(renderPanel(slot.tab), slot.element, `${slot.id}-${slot.tab}`),
      )}
    </div>
  );
}

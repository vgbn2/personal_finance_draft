import React, { useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  Compass,
  Cpu,
  Database,
  Eye,
  LayoutDashboard,
  Settings,
  Shield,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { API_ENDPOINTS, getAuthHeaders } from '../../lib/api';
import { WORKSPACES, type WorkspaceId } from '../../lib/terminal_workspace';

interface SidebarProps {
  open: boolean;
  onClose: () => void;
  activeWorkspace?: WorkspaceId;
  onWorkspaceChange?: (ws: WorkspaceId) => void;
  onOpenSettings?: () => void;
}

const WORKSPACE_ICONS: Record<WorkspaceId, React.ComponentType<{ className?: string }>> = {
  desk: LayoutDashboard,
  bots: Bot,
  quant: Cpu,
  ops: Activity,
};

// What: 44px persistent IconRail on desktop (>=1024px) and slide-in Research Controls drawer on narrow viewports (<1024px).
// Does: Provides 1-click workspace switching, a floating Research Controls popover, a colour-blind-safe palette toggle, and Settings access.
// Why: Reclaims 216px of horizontal chart/table space on desktop while preserving full Research Controls and mobile drawer parity.
export function Sidebar({
  open,
  onClose,
  activeWorkspace = 'desk',
  onWorkspaceChange,
  onOpenSettings,
}: SidebarProps) {
  const [timeframe, setTimeframe] = useState('1h');
  const [model, setModel] = useState('XGBoost Ranker');
  const [universe, setUniverse] = useState<any[]>([]);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [cbSafe, setCbSafe] = useState(false);

  useEffect(() => {
    const hydrateUniverse = async () => {
      try {
        const headers = await getAuthHeaders();
        const res = await fetch(API_ENDPOINTS.UNIVERSE, { headers });
        const data = await res.json();
        if (data.ok && Array.isArray(data.entries)) {
          setUniverse(data.entries);
        }
      } catch (err) {
        console.error('Failed to fetch universe', err);
      }
    };

    hydrateUniverse();
  }, []);

  const togglePalette = () => {
    const next = !cbSafe;
    setCbSafe(next);
    if (typeof document !== 'undefined') {
      if (next) {
        document.documentElement.setAttribute('data-palette', 'cb-safe');
      } else {
        document.documentElement.removeAttribute('data-palette');
      }
    }
  };

  const controlsBody = (
    <div className="space-y-4">
      {/* Pillar 1: Data Ingestion */}
      <div className="sb-section">
        <h3 className="font-heading text-xs font-bold text-[var(--text-main)] uppercase tracking-wider mb-3 flex items-center gap-2">
          <Database className="w-3.5 h-3.5 text-[var(--color-brand-cyan)]" />
          <span>Data Ingestion</span>
        </h3>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-muted)]">Timeframe</label>
            <div className="grid grid-cols-3 gap-1">
              {['1m', '5m', '15m', '1h', '4h', '1d'].map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={cn(
                    'text-xs font-mono py-1 rounded-md transition-colors cursor-pointer',
                    timeframe === tf
                      ? 'bg-[var(--bg-tertiary)] border border-[var(--border-focus)] text-[var(--text-main)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-tertiary)]',
                  )}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-muted)]">Universe Scope</label>
            <select
              aria-label="Universe scope"
              className="w-full bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] rounded-md px-2.5 py-1.5 text-xs text-[var(--text-main)]"
            >
              <option>All Markets ({universe.length})</option>
              <option>Crypto Spot</option>
              <option>Equities</option>
              <option>FX Majors</option>
            </select>
          </div>
        </div>
      </div>

      {/* Pillar 2: Intelligence Engine */}
      <div className="sb-section model">
        <h3 className="font-heading text-xs font-bold text-[var(--text-main)] uppercase tracking-wider mb-3 flex items-center gap-2">
          <Cpu className="w-3.5 h-3.5 text-[var(--color-brand-violet)]" />
          <span>Intelligence Engine</span>
        </h3>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[var(--text-muted)]">Active Model</label>
            <select
              aria-label="Active model"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="w-full bg-[var(--bg-tertiary)] border border-[var(--border-subtle)] rounded-md px-2.5 py-1.5 text-xs text-[var(--text-main)]"
            >
              <option>XGBoost Ranker</option>
              <option>LSTM Sequence</option>
              <option>HMM Regime Classifier</option>
              <option>Ensemble Meta-Model</option>
            </select>
          </div>
        </div>
      </div>

      {/* Pillar 3: Macro Regime */}
      <div className="sb-section macro">
        <h3 className="font-heading text-xs font-bold text-[var(--text-main)] uppercase tracking-wider mb-3 flex items-center gap-2">
          <Compass className="w-3.5 h-3.5 text-[var(--color-brand-amber)]" />
          <span>Macro Regime</span>
        </h3>
        <div className="text-[11px] font-mono text-[var(--text-muted)] space-y-1">
          <div className="flex justify-between">
            <span>Selected TF:</span>
            <span className="text-[var(--text-main)]">{timeframe}</span>
          </div>
          <div className="flex justify-between">
            <span>Model:</span>
            <span className="text-[var(--text-main)]">{model}</span>
          </div>
        </div>
      </div>

      {/* Pillar 4: Risk & Execution */}
      <div className="sb-section risk">
        <h3 className="font-heading text-xs font-bold text-[var(--text-main)] uppercase tracking-wider mb-3 flex items-center gap-2">
          <Shield className="w-3.5 h-3.5 text-[var(--color-brand-red)]" />
          <span>Risk &amp; Execution</span>
        </h3>
        <div className="text-[11px] font-mono text-[var(--text-muted)]">
          Fail-closed execution guard active.
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside
        id="dashboard-sidebar"
        aria-label="Research controls"
        data-open={open ? 'true' : 'false'}
        data-icon-rail="true"
        className="dashboard-sidebar w-[260px] lg:w-[44px] bg-[var(--bg-secondary)] border-r border-[var(--border-subtle)] h-full flex flex-col p-4 lg:p-0 lg:items-center lg:py-2 shrink-0 relative z-[1200]"
      >
        <button type="button" className="dashboard-sidebar-close" onClick={onClose}>
          Close controls
        </button>

        {/* Desktop 44px Icon Rail */}
        <div className="hidden lg:flex flex-col items-center justify-between h-full w-full">
          <div className="flex flex-col items-center gap-1 w-full">
            {WORKSPACES.map((ws) => {
              const Icon = WORKSPACE_ICONS[ws.id];
              const active = activeWorkspace === ws.id;
              return (
                <button
                  key={ws.id}
                  type="button"
                  onClick={() => onWorkspaceChange?.(ws.id)}
                  title={`[${ws.code}] ${ws.label}`}
                  aria-label={`Workspace ${ws.code} ${ws.label}`}
                  className={cn(
                    'relative w-full h-9 flex items-center justify-center transition-colors cursor-pointer',
                    active
                      ? 'text-[var(--color-brand-cyan)] bg-[var(--bg-tertiary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)]',
                  )}
                >
                  {active && (
                    <span className="absolute left-0 top-1 bottom-1 w-0.5 bg-[var(--color-brand-cyan)]" />
                  )}
                  <Icon className="w-4 h-4" />
                </button>
              );
            })}

            <div className="w-6 border-t border-[var(--border-subtle)] my-1.5" />

            <button
              type="button"
              onClick={() => setPopoverOpen((v) => !v)}
              aria-expanded={popoverOpen}
              aria-label="Toggle research controls popover"
              title="Research Controls"
              className={cn(
                'w-full h-9 flex items-center justify-center transition-colors cursor-pointer',
                popoverOpen
                  ? 'text-[var(--color-brand-cyan)] bg-[var(--bg-tertiary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)]',
              )}
            >
              <SlidersHorizontal className="w-4 h-4" />
            </button>

            <button
              type="button"
              data-palette-toggle="true"
              aria-pressed={cbSafe}
              onClick={togglePalette}
              title={cbSafe ? 'Colour-blind-safe palette: ON' : 'Colour-blind-safe palette: OFF'}
              aria-label="Toggle colour-blind-safe palette"
              className={cn(
                'w-full h-9 flex items-center justify-center transition-colors cursor-pointer',
                cbSafe
                  ? 'text-[var(--color-brand-cyan)] bg-[var(--bg-tertiary)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)]',
              )}
            >
              <Eye className="w-4 h-4" />
            </button>
          </div>

          <div className="flex flex-col items-center gap-1 w-full">
            <button
              type="button"
              onClick={() => onOpenSettings?.()}
              title="[11] Settings"
              aria-label="Open Settings"
              className="w-full h-9 flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)] transition-colors cursor-pointer"
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile/Tablet Drawer Body (<1024px) */}
        <div className="lg:hidden overflow-y-auto flex-1">
          {controlsBody}
        </div>
      </aside>

      {/* Desktop Floating Research Controls Popover */}
      {popoverOpen && (
        <div
          role="dialog"
          aria-label="Research controls popover"
          className="hidden lg:flex flex-col fixed left-[44px] top-[72px] bottom-[28px] w-[280px] bg-[var(--bg-secondary)] border-r border-[var(--border-subtle)] p-4 overflow-y-auto z-[1250]"
        >
          <div className="flex items-center justify-between mb-3 pb-2 border-b border-[var(--border-subtle)]">
            <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-[var(--text-main)]">
              Research Controls
            </span>
            <button
              type="button"
              onClick={() => setPopoverOpen(false)}
              aria-label="Close research controls popover"
              className="p-1 text-[var(--text-muted)] hover:text-[var(--text-main)] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {controlsBody}
        </div>
      )}
    </>
  );
}

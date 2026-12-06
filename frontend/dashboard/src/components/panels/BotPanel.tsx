import React, { useState, useEffect, useMemo } from 'react';
import { API_ENDPOINTS, getAuthHeaders } from '../../lib/api';
import { BotState, BotPosition, BotCycleResult } from '../../types';
import { cn } from '../../lib/utils';
import { DataGrid, type DataGridColumn } from '../common/DataGrid';

function formatAge(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const h  = Math.floor(ms / 3600000);
  const m  = Math.floor((ms % 3600000) / 60000);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

// Safe JSON body reader for bot API calls.
// Checks HTTP status and parses JSON inside a guard so HTML SPA fallbacks or 503 gateways render an actionable message instead of raw syntax errors.
// Without guarded parsing, Vite preview or disconnected backends surface `Unexpected token '<', "<!doctype "...` to operators.
async function readBotJsonResponse(res: Response): Promise<{ ok: boolean; data: any; error?: string }> {
  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    return { ok: false, data: null, error: `API unreachable (HTTP ${res.status})` };
  }
  if (contentType && !contentType.toLowerCase().includes('application/json')) {
    return { ok: false, data: null, error: 'API unreachable (non-JSON response)' };
  }
  try {
    const data = await res.json();
    return { ok: true, data };
  } catch {
    return { ok: false, data: null, error: 'API unreachable (non-JSON response)' };
  }
}

export function BotPanel() {
  const [state, setState] = useState<BotState | null>(null);
  const [loading, setLoading] = useState(true);
  const [cycling, setCycling] = useState(false);
  const [sellingId, setSellingId] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<BotCycleResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{ type: 'cycle' | 'sell'; target?: BotPosition } | null>(null);
  const [tradePin, setTradePin] = useState('');

  const positionColumns = useMemo<DataGridColumn<BotPosition>[]>(
    () => [
      {
        accessorKey: 'slug',
        header: 'Market',
        cell: ({ row }) => (
          <span className="max-w-[200px] block truncate text-[var(--text-main)] font-medium" title={row.original.slug}>
            {row.original.slug}
          </span>
        ),
      },
      {
        accessorKey: 'side',
        header: 'Side',
        cell: ({ row }) => (
          <span
            className={cn(
              'px-1.5 py-0.5 rounded text-[10px] font-bold tracking-wider',
              row.original.side === 'YES'
                ? 'bg-[var(--color-brand-green)]/10 text-[var(--color-brand-green)]'
                : 'bg-[var(--color-brand-red)]/10 text-[var(--color-brand-red)]',
            )}
          >
            {row.original.side}
          </span>
        ),
      },
      {
        accessorKey: 'fillPrice',
        header: 'Entry',
        cell: ({ row }) => <span className="text-[var(--text-muted)] font-mono tabular-nums">{row.original.fillPrice.toFixed(3)}</span>,
      },
      {
        accessorKey: 'targetPrice',
        header: 'Target',
        cell: ({ row }) => <span className="text-[var(--color-brand-cyan)] font-mono tabular-nums">{row.original.targetPrice.toFixed(3)}</span>,
      },
      {
        accessorKey: 'stopPrice',
        header: 'Stop',
        cell: ({ row }) => <span className="text-[var(--color-brand-red)] font-mono tabular-nums">{row.original.stopPrice.toFixed(3)}</span>,
      },
      {
        accessorKey: 'aiProbabilityAtEntry',
        header: 'AI Prob',
        cell: ({ row }) => <span className="font-mono tabular-nums">{(row.original.aiProbabilityAtEntry * 100).toFixed(0)}%</span>,
      },
      {
        accessorKey: 'entryTimestamp',
        header: 'Age',
        cell: ({ row }) => <span className="text-[var(--text-muted)] font-mono tabular-nums">{formatAge(row.original.entryTimestamp)}</span>,
      },
      {
        id: 'action',
        enableSorting: false,
        header: 'Action',
        cell: ({ row }) => (
          <button
            type="button"
            onClick={() => setConfirmAction({ type: 'sell', target: row.original })}
            disabled={sellingId === row.original.positionId}
            className="px-2.5 py-1 rounded border border-[var(--color-brand-red)]/40 text-[var(--color-brand-red)] hover:bg-[var(--color-brand-red)]/20 transition-colors disabled:opacity-40 font-mono text-[10px] cursor-pointer"
          >
            {sellingId === row.original.positionId ? '...' : 'Sell'}
          </button>
        ),
      },
    ],
    [sellingId],
  );

  const cycleColumns = useMemo<DataGridColumn<BotCycleResult>[]>(
    () => [
      {
        accessorKey: 'startedAt',
        header: 'Timestamp',
        cell: ({ row }) => (
          <span className="text-[var(--text-muted)] font-mono tabular-nums">
            {new Date(row.original.startedAt).toLocaleTimeString()}
          </span>
        ),
      },
      {
        accessorKey: 'sellsExecuted',
        header: 'Sells',
        cell: ({ row }) => <span className="text-[var(--color-brand-green)] font-mono tabular-nums">{row.original.sellsExecuted}</span>,
      },
      {
        accessorKey: 'buysFilled',
        header: 'Buys',
        cell: ({ row }) => <span className="text-[var(--color-brand-cyan)] font-mono tabular-nums">{row.original.buysFilled}</span>,
      },
      {
        id: 'errors',
        accessorFn: (row) => row.errors.length,
        header: 'Errors',
        cell: ({ row }) => (
          <span className={cn('font-mono tabular-nums', row.original.errors.length > 0 ? 'text-[var(--color-brand-red)]' : 'text-[var(--text-muted)]')}>
            {row.original.errors.length}
          </span>
        ),
      },
      {
        accessorKey: 'dryRun',
        header: 'Mode',
        cell: ({ row }) => (
          <span
            className={cn(
              'px-1.5 py-0.5 rounded text-[10px] font-bold tracking-wider uppercase',
              row.original.dryRun ? 'bg-slate-800 text-slate-400' : 'bg-[var(--color-brand-amber)]/10 text-[var(--color-brand-amber)]',
            )}
          >
            {row.original.dryRun ? 'dry' : 'live'}
          </span>
        ),
      },
    ],
    [],
  );

  const hydrate = async () => {
    try {
      const res  = await fetch(API_ENDPOINTS.BOT_STATUS, { headers: await getAuthHeaders() });
      const parsed = await readBotJsonResponse(res);
      if (!parsed.ok) {
        setError(parsed.error ?? 'API unreachable (non-JSON response)');
      } else if (parsed.data?.ok) {
        setState(parsed.data);
        setError(null);
      } else {
        setError(parsed.data?.error ?? 'Failed to load bot state');
      }
    } catch (e: any) {
      setError(e?.message || 'API unreachable');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { hydrate(); }, []);

  const executeRunCycle = async () => {
    setCycling(true);
    setError(null);
    try {
      const res  = await fetch(API_ENDPOINTS.BOT_CYCLE, {
        method:  'POST',
        headers: await getAuthHeaders(),
        body:    JSON.stringify({
          live: state?.config.liveTrading ? 'true' : 'false',
          pin: tradePin || undefined,
        }),
      });
      const parsed = await readBotJsonResponse(res);
      if (!parsed.ok) setError(parsed.error ?? 'API unreachable (non-JSON response)');
      else if (parsed.data?.cycleId) setLastResult(parsed.data);
      else setError(parsed.data?.error ?? 'Cycle failed');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setCycling(false);
      setConfirmAction(null);
      setTradePin('');
      await hydrate();
    }
  };

  const executeForceSell = async (pos: BotPosition) => {
    setSellingId(pos.positionId);
    setError(null);
    try {
      const res  = await fetch(API_ENDPOINTS.BOT_SELL, {
        method:  'POST',
        headers: await getAuthHeaders(),
        body:    JSON.stringify({
          position_id: pos.positionId,
          pin: tradePin || undefined,
        }),
      });
      const parsed = await readBotJsonResponse(res);
      if (!parsed.ok) setError(parsed.error ?? 'API unreachable (non-JSON response)');
      else if (!parsed.data?.ok) setError(parsed.data?.error ?? 'Sell failed');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSellingId(null);
      setConfirmAction(null);
      setTradePin('');
      await hydrate();
    }
  };

  const cfg = state?.config;

  /* Persistent panel shell during initial hydration.
     Renders the header, status badge, disabled action button, and inline loading state instead of collapsing to a single div.
     Without it, rapid tab switches onto [09] Edge Bot while /api/bot/status is pending leave <main> with only 1 DOM node and 0 controls. */
  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 sm:space-y-6 animate-in fade-in slide-in-from-bottom-2 duration-300">

      {/* ── Header ── */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <h2 className="font-heading font-bold text-base uppercase tracking-wider text-[var(--text-main)] flex items-center gap-2">
            <span>Sovereign Execution Engine</span>
          </h2>
          <span className={cn(
            'text-[10px] font-mono px-2 py-0.5 rounded border font-semibold tracking-wider',
            cfg?.enabled
              ? 'bg-[var(--color-brand-green)]/10 border-[var(--color-brand-green)]/40 text-[var(--color-brand-green)]'
              : 'bg-slate-900/60 border-slate-700 text-slate-400'
          )}>
            {loading ? 'LOADING' : cfg?.enabled ? 'ACTIVE' : 'DISABLED'}
          </span>
          {cfg?.liveTrading && (
            <span className="text-[10px] font-mono px-2 py-0.5 rounded border bg-[var(--color-brand-red)]/10 border-[var(--color-brand-red)]/40 text-[var(--color-brand-red)] animate-pulse font-semibold">
              LIVE AUTHORIZED
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => setConfirmAction({ type: 'cycle' })}
          disabled={loading || cycling}
          className={cn(
            'min-h-[28px] px-4 py-1.5 rounded border text-xs font-mono font-semibold transition-all shadow-sm cursor-pointer',
            loading || cycling
              ? 'border-slate-700 text-slate-500 bg-slate-900/50 cursor-not-allowed'
              : 'border-[var(--color-brand-cyan)]/50 text-[var(--color-brand-cyan)] bg-[var(--color-brand-cyan)]/10 hover:bg-[var(--color-brand-cyan)]/20 hover:border-[var(--color-brand-cyan)]'
          )}
        >
          {cycling ? '⟳ Running Automation Cycle...' : '▶ Trigger Instant Pass'}
        </button>
      </div>

      {loading && (
        <div className="bg-[var(--bg-secondary)] border border-[var(--border-subtle)] rounded-xl p-6 text-center text-[var(--text-muted)] font-mono text-xs animate-pulse">
          Loading Sovereign Execution State...
        </div>
      )}

      {!loading && error && (
        <div className="text-xs font-mono text-[var(--color-brand-red)] bg-[var(--color-brand-red)]/10 border border-[var(--color-brand-red)]/30 rounded px-3 py-2">
          {error}
        </div>
      )}

      {!loading && (
        <>
          {/* ── Stats grid ── */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {[
          { label: 'Balance (pUSD)', value: cfg ? `$${(state?.balance ?? 0).toFixed(2)}` : '—', color: 'var(--color-brand-cyan)' },
          { label: 'Open Positions', value: `${state?.positions.length ?? 0} / ${cfg?.maxPositions ?? 0}`, color: 'var(--color-brand-violet)' },
          { label: 'Last Cycle', value: state?.lastCycleAt ? new Date(state.lastCycleAt).toLocaleTimeString() : 'never', color: 'var(--color-brand-amber)' },
          { label: 'Execution Mode', value: cfg?.liveTrading ? 'LIVE' : 'DRY-RUN', color: cfg?.liveTrading ? 'var(--color-brand-red)' : 'var(--color-brand-green)' },
        ].map(({ label, value, color }) => (
          <div key={label} className="bg-[var(--bg-secondary)] border border-[var(--border-subtle)] rounded-xl p-4 relative overflow-hidden shadow-sm">
            <div className="absolute left-0 top-0 bottom-0 w-[3px]" style={{ backgroundColor: color }} />
            <div className="text-[10px] font-mono text-[var(--text-muted)] uppercase tracking-widest mb-1">{label}</div>
            <div className="font-mono text-lg text-[var(--text-main)] font-semibold tracking-tight">{value}</div>
          </div>
        ))}
      </div>

      {/* ── Last cycle result ── */}
      {lastResult && (
        <div className="bg-[var(--bg-secondary)] border border-[var(--border-subtle)] rounded-xl p-4 text-xs font-mono space-y-1 shadow-sm">
          <div className="text-[var(--color-brand-cyan)] font-bold mb-1 uppercase tracking-wider">Last Cycle Result</div>
          <div>Sold: <span className="text-[var(--color-brand-green)]">{lastResult.sellsExecuted}</span> | Bought: <span className="text-[var(--color-brand-cyan)]">{lastResult.buysFilled}</span> | Dry-run: {lastResult.dryRun ? 'yes' : 'no'}</div>
          {lastResult.errors.length > 0 && (
            <div className="text-[var(--color-brand-red)]">{lastResult.errors.join(' | ')}</div>
          )}
        </div>
      )}

      {/* ── Open positions ── */}
      <div className="bg-[var(--bg-secondary)] border border-[var(--border-subtle)] rounded-xl overflow-hidden shadow-sm">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] text-xs font-mono text-[var(--text-muted)] uppercase tracking-widest flex items-center justify-between">
          <span>Open Positions ({state?.positions.length ?? 0})</span>
          <span className="text-[10px] text-[var(--text-faint)]">Target Edge Execution</span>
        </div>
        {!state?.positions.length ? (
          <div className="px-4 py-8 text-center text-[var(--text-muted)] font-mono text-xs">No active positions in current engine cycle</div>
        ) : (
          <DataGrid
            data={state.positions}
            columns={positionColumns}
            pageSize={25}
            getRowId={(row) => row.positionId}
            showPagination={state.positions.length > 25}
            emptyMessage="No active positions in current engine cycle"
          />
        )}
      </div>

      {/* ── Cycle history ── */}
      {(state?.cycleHistory.length ?? 0) > 0 && (
        <div className="bg-[var(--bg-secondary)] border border-[var(--border-subtle)] rounded-xl overflow-hidden shadow-sm">
          <div className="px-4 py-3 border-b border-[var(--border-subtle)] text-xs font-mono text-[var(--text-muted)] uppercase tracking-widest">
            Cycle Execution Audit (Last 10 Pass Logs)
          </div>
          <DataGrid
            data={state?.cycleHistory.slice(0, 10) ?? []}
            columns={cycleColumns}
            pageSize={10}
            getRowId={(row) => row.cycleId}
            showPagination={false}
            emptyMessage="No cycle executions recorded yet."
          />
        </div>
      )}

          {/* ── Config summary ── */}
          <div className="bg-[var(--bg-secondary)] border border-[var(--border-subtle)] rounded-xl p-4 shadow-sm">
            <div className="text-xs font-mono text-[var(--text-muted)] uppercase tracking-widest mb-3">Bot Parameter Matrix</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono">
              {cfg && Object.entries({
                'Min Edge Floor':   `${((cfg.minEdgeThreshold ?? 0) * 100).toFixed(0)}%`,
                'Bet Size (USDC)': `$${cfg.positionSizeUsdc}`,
                'Max Positions':   cfg.maxPositions,
                'Stop Loss Floor': `${((cfg.stopLossPct ?? 0) * 100).toFixed(0)}%`,
                'Capture Ratio':   `${((cfg.edgeCaptureRatio ?? 0) * 100).toFixed(0)}%`,
                'Cycle Interval':  `${cfg.intervalMinutes} min`,
              }).map(([k, v]) => (
                <div key={k} className="flex justify-between items-center p-2 rounded bg-[var(--bg-primary)] border border-[var(--border-subtle)]">
                  <span className="text-[var(--text-muted)]">{k}</span>
                  <span className="text-[var(--text-main)] font-semibold">{v}</span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {/* ── Confirmation Modal ── */}
      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 animate-in fade-in duration-200">
          <div className="bg-[var(--bg-secondary)] border border-[var(--border-subtle)] rounded-xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <h3 className="font-heading font-bold text-lg text-[var(--text-main)]">
              {confirmAction.type === 'cycle' ? 'Confirm Automation Cycle' : 'Confirm Force Liquidation'}
            </h3>
            <p className="text-xs font-mono text-[var(--text-muted)] leading-relaxed">
              {confirmAction.type === 'cycle'
                ? `Execute immediate automation cycle in ${cfg?.liveTrading ? 'LIVE TRADING' : 'DRY-RUN'} mode?`
                : `Force sell position ${confirmAction.target?.slug} (${confirmAction.target?.side}) at market price?`}
            </p>
            {(cfg?.liveTrading || confirmAction.type === 'sell') && (
              <div className="space-y-1">
                <label htmlFor="bot-trade-pin" className="text-[10px] font-mono text-[var(--color-brand-red)] uppercase font-semibold">
                  {cfg?.liveTrading ? 'Trade PIN Required for Live Execution' : 'Trade PIN Required for Force Liquidation'}
                </label>
                <input
                  id="bot-trade-pin"
                  type="password"
                  value={tradePin}
                  onChange={(e) => setTradePin(e.target.value)}
                  placeholder="Enter Trade PIN"
                  className="w-full bg-[var(--bg-primary)] border border-slate-700 rounded px-3 py-2 text-xs font-mono text-[var(--text-main)] focus-visible:outline-2 focus-visible:outline-[var(--color-brand-red)] focus:border-[var(--color-brand-red)]"
                />
              </div>
            )}
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => { setConfirmAction(null); setTradePin(''); }}
                className="px-4 py-2 rounded text-xs font-mono text-[var(--text-muted)] hover:bg-[var(--bg-primary)] transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (confirmAction.type === 'cycle') {
                    void executeRunCycle();
                  } else if (confirmAction.target) {
                    void executeForceSell(confirmAction.target);
                  }
                }}
                className={cn(
                  'px-4 py-2 rounded text-xs font-mono font-semibold transition-colors cursor-pointer',
                  confirmAction.type === 'sell' || cfg?.liveTrading
                    ? 'bg-[var(--color-brand-red)] hover:bg-red-600 text-white'
                    : 'bg-[var(--color-brand-cyan)] hover:bg-cyan-500 text-black'
                )}
              >
                Confirm &amp; Execute
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

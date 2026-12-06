import React, { useState, useEffect, useMemo } from 'react';
import { TradeSignal } from '../../types';
import { cn } from '../../lib/utils';
import { Eye, ShieldAlert } from 'lucide-react';
import { API_ENDPOINTS, getAuthHeaders } from '../../lib/api';
import { DataGrid, type DataGridColumn } from '../common/DataGrid';

export function SignalPanel() {
  const [signals, setSignals] = useState<TradeSignal[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [holdProgress, setHoldProgress] = useState(0);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    const hydrateSignals = async () => {
      try {
        const headers = await getAuthHeaders();
        const res = await fetch(API_ENDPOINTS.SIGNAL, { headers });
        const data = await res.json();
        if (data.ok && Array.isArray(data.signals)) {
          const normalized = data.signals.map((s: any) => ({
            id: s.signal_id,
            asset: s.symbol,
            model: s.model,
            direction: s.direction.toUpperCase(),
            confidence: s.confidence,
            status: s.expired || !s.active ? 'REJECTED' : s.promoted ? 'REVIEWED' : 'GATED',
            timestamp: s.as_of,
            evidenceId: s.family || 'N/A',
            validUntil: s.valid_until,
            reason: s.reason
          }));
          setSignals(normalized);
        }
      } catch (err) {
        console.error('Failed to fetch signals', err);
      } finally {
        setLoading(false);
      }
    };

    hydrateSignals();
  }, []);

  const gatedCount = signals.filter(s => s.status === 'GATED').length;

  const toggleSelect = (id: string) => {
    if (!signals.some(signal => signal.id === id && signal.status === 'GATED')) return;
    setSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const handlePromote = async () => {
    if (selectedIds.length === 0 || verifying) return;
    
    setVerifying(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(API_ENDPOINTS.SIGNAL + '/promote', {
        method: 'POST',
        headers,
        body: JSON.stringify({ signalIds: selectedIds })
      });
      const data = await res.json();

      if (data.ok) {
        alert(`${selectedIds.length} signal review decisions recorded. No order was executed.`);
        setSignals(prev => prev.map(s => selectedIds.includes(s.id) ? { ...s, status: 'REVIEWED' } : s));
        setSelectedIds([]);
      } else {
        throw new Error(data.error || 'Promotion failed');
      }
    } catch (err: any) {
      console.error('Promotion failed', err);
      alert(`Promotion Failed: ${err.message}`);
    } finally {
      setVerifying(false);
      setHoldProgress(0);
    }
  };

  const startHold = () => {
    if (selectedIds.length === 0 || verifying) return;
    const interval = setInterval(() => {
      setHoldProgress(prev => {
        if (prev >= 100) {
          clearInterval(interval);
          handlePromote();
          return 100;
        }
        return prev + 5;
      });
    }, 100);
    
    const endHold = () => {
      clearInterval(interval);
      setHoldProgress(0);
      window.removeEventListener('mouseup', endHold);
    };
    window.addEventListener('mouseup', endHold);
  };

  return (
    <div className="flex-1 overflow-y-auto flex flex-col bg-[var(--bg-primary)] animate-in slide-in-from-bottom-2 duration-300">
      
      <div className="p-4 sm:p-5 pb-2">
        <h2 className="text-base font-mono font-bold uppercase tracking-wider text-[var(--text-main)] mb-1">Candidate Signal Queue</h2>
        <p className="text-[var(--text-muted)] text-xs mb-4 max-w-2xl">
          Review fresh model candidates before recording a decision. This queue does not execute orders.
        </p>
      </div>

      <div className="px-4 sm:px-5 flex-1">
        <div className="bg-[var(--bg-secondary)] border border-[var(--border-subtle)] rounded-xl shadow-sm overflow-hidden">
          {loading ? (
            <div className="text-center py-8 font-mono text-[10px] text-[var(--text-faint)]">
              Hydrating from backend matrix...
            </div>
          ) : (
            <SignalDataGrid
              signals={signals}
              selectedIds={selectedIds}
              setSelectedIds={setSelectedIds}
              toggleSelect={toggleSelect}
            />
          )}
        </div>
      </div>

      {/* Promotion Gate */}
      <div className="mt-auto bg-[var(--bg-secondary)] border-t border-[var(--border-subtle)] text-[var(--text-main)] p-3 sm:p-4 flex flex-wrap items-center justify-between gap-3 shrink-0 z-10 px-4 sm:px-5">
        <div className="flex items-center gap-2.5 text-xs sm:text-sm">
          <ShieldAlert className="w-4 h-4 text-[var(--color-brand-amber)] shrink-0" />
          <span className="font-mono font-bold text-[var(--text-main)]">{gatedCount} Candidates Pending Review</span>
          <span className="text-[var(--text-muted)] text-xs font-mono">({selectedIds.length} Selected)</span>
        </div>
        
        <button 
          type="button"
          onMouseDown={startHold}
          className={cn(
            "min-h-[28px] relative bg-[var(--color-brand-cyan)] hover:bg-opacity-90 text-slate-950 font-mono font-bold tracking-wide uppercase text-xs px-4 py-2 transition-all active:scale-95 overflow-hidden",
            (selectedIds.length === 0 || verifying) && "opacity-60 cursor-not-allowed bg-[var(--bg-tertiary)] text-[var(--text-muted)] border border-[var(--border-subtle)]"
          )}
        >
          <span className="relative z-10">
            {verifying ? '[RECORDING...]' : `[REVIEW & RECORD] (${holdProgress > 0 ? 'HOLDING...' : 'Hold 2s'})`}
          </span>
          {holdProgress > 0 && (
            <div 
              className="absolute left-0 top-0 bottom-0 bg-white/20 transition-all duration-100" 
              style={{ width: `${holdProgress}%` }} 
            />
          )}
        </button>
      </div>

    </div>
  );
}

// What: TanStack Table wrapper for the Candidate Signal Queue.
// Does: Provides sortable columns, bounded pagination, and gated-signal selection checkboxes.
// Why: Standardizes SignalPanel on @tanstack/react-table without altering the hold-to-record promotion guard.
function SignalDataGrid({
  signals,
  selectedIds,
  setSelectedIds,
  toggleSelect,
}: {
  signals: TradeSignal[];
  selectedIds: string[];
  setSelectedIds: React.Dispatch<React.SetStateAction<string[]>>;
  toggleSelect: (id: string) => void;
}) {
  const columns = useMemo<DataGridColumn<TradeSignal>[]>(
    () => [
      {
        id: 'select',
        enableSorting: false,
        header: () => {
          const gated = signals.filter((s) => s.status === 'GATED');
          return (
            <input
              type="checkbox"
              aria-label="Select all gated signals"
              onChange={(e) => {
                if (e.target.checked) setSelectedIds(gated.map((s) => s.id));
                else setSelectedIds([]);
              }}
              checked={gated.length > 0 && selectedIds.length === gated.length}
              className="accent-[var(--color-brand-cyan)] rounded"
            />
          );
        },
        cell: ({ row }) => {
          const signal = row.original;
          const isSelected = selectedIds.includes(signal.id);
          return (
            <input
              type="checkbox"
              aria-label={`Select signal ${signal.asset}`}
              checked={isSelected}
              disabled={signal.status !== 'GATED'}
              onChange={() => toggleSelect(signal.id)}
              className="accent-[var(--color-brand-cyan)] rounded"
            />
          );
        },
      },
      {
        accessorKey: 'asset',
        header: 'Asset',
        cell: ({ row }) => {
          const signal = row.original;
          return (
            <div className="font-bold flex flex-col group relative" title={`Source report: ${signal.timestamp || 'unknown'}`}>
              <span className="border-b border-dashed border-gray-400 w-fit">{signal.asset}</span>
            </div>
          );
        },
      },
      {
        accessorKey: 'model',
        header: 'Model',
        cell: ({ row }) => <span className="text-[var(--color-brand-violet)]">{row.original.model}</span>,
      },
      {
        accessorKey: 'direction',
        header: 'Direction',
        cell: ({ row }) => {
          const dir = row.original.direction;
          return (
            <span
              className={cn(
                'px-1.5 py-0.5 rounded text-[10px] font-bold tracking-wider',
                dir === 'LONG'
                  ? 'bg-[var(--color-brand-green)]/10 text-[var(--color-brand-green)]'
                  : dir === 'SHORT'
                    ? 'bg-[var(--color-brand-red)]/10 text-[var(--color-brand-red)]'
                    : 'bg-[var(--color-brand-amber)]/10 text-[var(--color-brand-amber)]',
              )}
            >
              {dir}
            </span>
          );
        },
      },
      {
        accessorKey: 'confidence',
        header: 'Confidence',
        cell: ({ row }) => (
          <div className="flex items-center gap-2 min-w-[120px]">
            <span className="block w-8 text-right tabular-nums">{(row.original.confidence * 100).toFixed(0)}%</span>
            <div className="flex-1 h-1 bg-[var(--bg-tertiary)] rounded overflow-hidden">
              <div
                className="h-full bg-[var(--color-brand-violet)] transition-all"
                style={{ width: `${row.original.confidence * 100}%` }}
              />
            </div>
          </div>
        ),
      },
      {
        accessorKey: 'status',
        header: 'Status',
        cell: ({ row }) => {
          const status = row.original.status;
          return (
            <span
              className={cn(
                'px-2 py-0.5 rounded-full text-[10px] uppercase font-bold tracking-widest border',
                status === 'GATED'
                  ? 'border-[var(--color-brand-amber)] text-[var(--color-brand-amber)]'
                  : status === 'REJECTED'
                    ? 'border-[var(--color-brand-red)] text-[var(--color-brand-red)] opacity-50'
                    : 'border-[var(--color-brand-green)] text-[var(--color-brand-green)]',
              )}
            >
              {status}
            </span>
          );
        },
      },
      {
        id: 'evidence',
        enableSorting: false,
        header: 'Evidence',
        cell: () => (
          <div className="text-right">
            <button
              type="button"
              className="min-h-[28px] inline-flex items-center justify-center gap-1.5 px-2 py-1 text-[10px] border border-[var(--border-focus)] bg-[var(--bg-secondary)] hover:bg-[var(--bg-tertiary)] hover:border-[var(--color-brand-cyan)] text-[var(--text-main)] transition-colors"
            >
              <Eye className="w-3 h-3 text-[var(--color-brand-cyan)]" />
              [VIEW]
            </button>
          </div>
        ),
      },
    ],
    [signals, selectedIds, setSelectedIds, toggleSelect],
  );

  return (
    <DataGrid
      data={signals}
      columns={columns}
      pageSize={25}
      getRowId={(row) => row.id}
      emptyMessage="No active signals found in current research window."
    />
  );
}

import React, { useEffect, useMemo, useState } from 'react';
import { flexRender } from '@tanstack/react-table';
import {
  getCoreRowModel,
  getPaginationRowModel,
  useLegacyTable,
  type LegacyColumnDef,
} from '@tanstack/react-table/legacy';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { formatMarketAge, formatMarketValue } from '../../../lib/market_monitor';

export type SortDirection = 'asc' | 'desc';

/* Client-side page size cap for the Configured Instruments table.
   Bounds the rendered tbody slice to at most 25 rows per page with Prev/Next navigation.
   Without it, large instrument snapshots render >1,800 unvirtualized DOM nodes inside <main>, degrading layout and interaction responsiveness. */
const PAGE_SIZE = 25;

interface InstrumentTableProps {
  visibleRows: any[];
  totalRows: number;
  query: string;
  setQuery: (q: string) => void;
  family: string;
  setFamily: (f: string) => void;
  families: string[];
  freshness: string;
  setFreshness: (f: string) => void;
  sortKey: string;
  sortDirection: SortDirection;
  onSort: (key: string) => void;
}

function freshnessTone(state: string) {
  if (state === 'fresh') return 'bg-[var(--color-brand-green)]/10 text-[var(--color-brand-green)] border border-[var(--color-brand-green)]/20';
  if (state === 'delayed') return 'bg-[var(--color-brand-amber)]/10 text-[var(--color-brand-amber)] border border-[var(--color-brand-amber)]/20';
  return 'bg-[var(--color-brand-red)]/10 text-[var(--color-brand-red)] border border-[var(--color-brand-red)]/20';
}

function updateTone(state: string) {
  if (state === 'running' || state === 'queued') {
    return 'bg-[var(--color-brand-cyan)]/10 text-[var(--color-brand-cyan)] border border-[var(--color-brand-cyan)]/20';
  }
  if (state === 'failed') return 'bg-[var(--color-brand-red)]/10 text-[var(--color-brand-red)] border border-[var(--color-brand-red)]/20';
  if (state === 'succeeded') return 'bg-[var(--color-brand-green)]/10 text-[var(--color-brand-green)] border border-[var(--color-brand-green)]/20';
  return 'bg-[var(--bg-tertiary)] text-[var(--text-muted)] border border-[var(--border-subtle)]';
}

// What: Configured instruments ledger table backed by @tanstack/react-table with 25-row bounded pagination.
// Does: Renders instrument rows with external sort callbacks, family/freshness filters, and Prev/Next pagination controls.
// Why: Standardizes table rendering on TanStack Table while preserving all QuoteHealthPanel sort/filter/pagination contracts.
export function InstrumentTable({
  visibleRows,
  totalRows,
  query,
  setQuery,
  family,
  setFamily,
  families,
  freshness,
  setFreshness,
  sortKey,
  sortDirection,
  onSort,
}: InstrumentTableProps) {
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: PAGE_SIZE });

  /* Pagination reset on filter or sort mutation.
     Resets the active page back to 1 whenever search query, family, freshness, or sort order changes.
     Without it, filtering a large table down to fewer rows leaves operators stranded on an out-of-range page. */
  useEffect(() => {
    setPagination((prev) => ({ ...prev, pageIndex: 0 }));
  }, [query, family, freshness, sortKey, sortDirection]);

  const columns = useMemo<LegacyColumnDef<any, any>[]>(
    () => [
      {
        id: 'symbol',
        header: () => 'Instrument',
        cell: ({ row }) => {
          const item = row.original;
          return (
            <>
              <div className="font-bold text-[var(--text-main)]">{item.symbol}</div>
              <div
                className="text-[9px] text-[var(--text-faint)] max-w-40 truncate font-mono"
                title={item.display_name || item.symbol}
              >
                {item.display_name || item.market}
              </div>
            </>
          );
        },
      },
      {
        id: 'value',
        header: () => 'Last value',
        cell: ({ row }) => {
          const item = row.original;
          return (
            <>
              <div className="font-semibold font-mono tabular-nums">{formatMarketValue(item)}</div>
              {item.freshness_state === 'stale' && (
                <div className="text-[9px] text-[var(--color-brand-amber)] font-mono">
                  last known
                </div>
              )}
            </>
          );
        },
      },
      {
        id: 'family',
        header: () => 'Family',
        cell: ({ row }) => (
          <span className="uppercase font-mono text-[10px] text-[var(--text-muted)]">
            {row.original.family}
          </span>
        ),
      },
      {
        id: 'provider',
        header: () => 'Source',
        cell: ({ row }) => {
          const item = row.original;
          return (
            <>
              <div className="max-w-36 truncate font-mono text-[10px]" title={item.provider}>
                {item.provider}
              </div>
              <div className="text-[9px] text-[var(--text-faint)] font-mono">
                {item.provider_state}
              </div>
            </>
          );
        },
      },
      {
        id: 'observed_at',
        header: () => 'Observed',
        cell: ({ row }) => (
          <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
            {row.original.observed_at ? new Date(row.original.observed_at).toLocaleString() : 'Never observed'}
          </span>
        ),
      },
      {
        id: 'age_ms',
        header: () => 'Age',
        cell: ({ row }) => (
          <span className="font-mono text-[10px] tabular-nums">
            {formatMarketAge(row.original.age_ms)}
          </span>
        ),
      },
      {
        id: 'freshness_state',
        header: () => 'Freshness',
        cell: ({ row }) => (
          <span
            className={cn(
              'px-2 py-0.5 rounded text-[9px] font-bold uppercase font-mono tracking-wider',
              freshnessTone(row.original.freshness_state),
            )}
          >
            {row.original.freshness_state}
          </span>
        ),
      },
      {
        id: 'update_state',
        header: () => 'Update',
        cell: ({ row }) => (
          <span
            className={cn(
              'px-2 py-0.5 rounded text-[9px] font-bold uppercase font-mono tracking-wider',
              updateTone(row.original.update_state),
            )}
          >
            {row.original.update_state}
          </span>
        ),
      },
    ],
    [],
  );

  const table = useLegacyTable({
    data: visibleRows,
    columns,
    getRowId: (row, idx) => String(row.instrument_id ?? idx),
    state: { pagination },
    onPaginationChange: setPagination,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  const totalPages = Math.max(1, table.getPageCount());
  const currentPage = Math.min(pagination.pageIndex + 1, totalPages);
  const startIndex = visibleRows.length === 0 ? 0 : pagination.pageIndex * PAGE_SIZE;
  const endIndex = Math.min(startIndex + PAGE_SIZE, visibleRows.length);
  const pagedRows = table.getRowModel().rows;

  return (
    <section className="shrink-0 bg-[var(--bg-secondary)] border border-[var(--border-subtle)] rounded-xl shadow-sm overflow-hidden min-w-0">
      <div className="p-3 sm:p-4 border-b border-[var(--border-subtle)] bg-[var(--bg-primary)] flex flex-col xl:flex-row gap-3 xl:items-center xl:justify-between">
        <div>
          <h3 className="font-heading text-xs font-bold uppercase tracking-wider text-[var(--text-main)]">
            Configured instruments
          </h3>
          <p className="font-mono text-[9px] text-[var(--text-faint)] tabular-nums">
            {visibleRows.length === 0
              ? `0 of ${totalRows} verified rows shown`
              : `${startIndex + 1}-${endIndex} of ${visibleRows.length} (${totalRows} total verified rows)`}
          </p>
        </div>
        <div className="flex flex-col sm:flex-row gap-2 min-w-0">
          <label className="relative min-w-0">
            <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-[var(--text-faint)]" />
            <span className="sr-only">Filter instruments</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Symbol, name, provider"
              className="w-full sm:w-52 pl-8 pr-2.5 py-1.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--text-main)] font-mono text-[10px] focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)] focus:border-[var(--color-brand-cyan)] transition-colors"
            />
          </label>
          <select
            aria-label="Filter by family"
            value={family}
            onChange={(e) => setFamily(e.target.value)}
            className="py-1.5 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--text-main)] font-mono text-[10px] focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)] focus:border-[var(--color-brand-cyan)] transition-colors cursor-pointer"
          >
            <option value="all">All families</option>
            {families.map((value: string) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by freshness"
            value={freshness}
            onChange={(e) => setFreshness(e.target.value)}
            className="py-1.5 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--text-main)] font-mono text-[10px] focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)] focus:border-[var(--color-brand-cyan)] transition-colors cursor-pointer"
          >
            <option value="all">All freshness</option>
            {['fresh', 'delayed', 'stale', 'missing', 'invalid'].map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="overflow-x-auto overflow-y-auto max-h-[420px] min-w-0">
        <table className="data-ledger min-w-[980px] w-full tabular-nums">
          <thead className="bg-[var(--bg-tertiary)] sticky top-0 z-10">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <th key={header.id}>
                    <button
                      type="button"
                      onClick={() => onSort(header.id)}
                      className="inline-flex items-center min-h-[28px] py-1 px-1.5 uppercase hover:text-[var(--text-main)] transition-colors font-mono font-semibold cursor-pointer"
                    >
                      {flexRender(header.column.columnDef.header, header.getContext())}
                      {sortKey === header.id ? (sortDirection === 'asc' ? ' ↑' : ' ↓') : ''}
                    </button>
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {pagedRows.length === 0 ? (
              <tr>
                <td
                  colSpan={8}
                  className="text-center py-10 font-mono text-[10px] text-[var(--text-faint)]"
                >
                  {totalRows === 0
                    ? 'No configured price-bearing instruments are available.'
                    : 'No instruments match the current filters.'}
                </td>
              </tr>
            ) : (
              pagedRows.map((row) => (
                <tr
                  key={row.id}
                  className="hover:bg-[var(--bg-primary)] border-b border-[var(--border-subtle)] last:border-0 transition-colors"
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {visibleRows.length > 0 && (
        <div
          data-instrument-pagination
          className="px-3 sm:px-4 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-primary)] flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
        >
          <span>
            {startIndex + 1}-{endIndex} of {visibleRows.length}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Previous page"
              disabled={!table.getCanPreviousPage()}
              onClick={() => table.previousPage()}
              className="inline-flex items-center gap-1 min-h-[28px] px-2.5 py-1 rounded border border-[var(--border-subtle)] hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-main)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Prev
            </button>
            <span data-instrument-page-indicator className="px-1.5 text-[var(--text-main)]">
              Page {currentPage} / {totalPages}
            </span>
            <button
              type="button"
              aria-label="Next page"
              disabled={!table.getCanNextPage()}
              onClick={() => table.nextPage()}
              className="inline-flex items-center gap-1 min-h-[28px] px-2.5 py-1 rounded border border-[var(--border-subtle)] hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-main)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

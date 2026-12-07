import React, { useEffect, useState } from 'react';
import { flexRender, type SortingState } from '@tanstack/react-table';
import {
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useLegacyTable,
  type LegacyColumnDef,
} from '@tanstack/react-table/legacy';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '../../lib/utils';

export type DataGridColumn<TData> = LegacyColumnDef<TData, any>;

interface DataGridProps<TData> {
  data: TData[];
  columns: DataGridColumn<TData>[];
  pageSize?: number;
  globalFilter?: string;
  emptyMessage?: string;
  tableClassName?: string;
  wrapperClassName?: string;
  getRowId?: (row: TData, index: number) => string;
  enableSorting?: boolean;
  showPagination?: boolean;
  paginationResetKey?: unknown;
  instrumentPaginationHooks?: boolean;
}

// What: Reusable headless data grid powered by @tanstack/react-table with sorting, filtering, and bounded pagination.
// Does: Renders a sticky-header tabular-nums table with optional client-side sorting, global filtering, and Prev/Next pagination.
// Why: Unifies data-grid behavior across QuoteHealth, Signal, AuditLog, and Bot panels while bounding DOM node counts.
export function DataGrid<TData>({
  data,
  columns,
  pageSize = 25,
  globalFilter = '',
  emptyMessage = 'No records available.',
  tableClassName = 'data-ledger w-full',
  wrapperClassName = 'overflow-x-auto min-w-0',
  getRowId,
  enableSorting = true,
  showPagination = true,
  paginationResetKey,
  instrumentPaginationHooks = false,
}: DataGridProps<TData>) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize });

  useEffect(() => {
    setPagination((prev) => ({ ...prev, pageIndex: 0, pageSize }));
  }, [pageSize, globalFilter, paginationResetKey]);

  const table = useLegacyTable({
    data,
    columns,
    getRowId,
    state: {
      sorting,
      globalFilter,
      pagination,
    },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: enableSorting ? getSortedRowModel() : undefined,
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: showPagination ? getPaginationRowModel() : undefined,
  });

  const filteredCount = table.getFilteredRowModel().rows.length;
  const pageRows = showPagination ? table.getRowModel().rows : table.getFilteredRowModel().rows;
  const totalPages = Math.max(1, table.getPageCount());
  const currentPage = Math.min(pagination.pageIndex + 1, totalPages);
  const startIndex = filteredCount === 0 ? 0 : pagination.pageIndex * pageSize + 1;
  const endIndex = Math.min((pagination.pageIndex + 1) * pageSize, filteredCount);

  return (
    <div className="min-w-0">
      <div className={wrapperClassName}>
        <table className={cn('tabular-nums', tableClassName)}>
          <thead className="bg-[var(--bg-tertiary)] sticky top-0 z-10">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  const canSort = enableSorting && header.column.getCanSort();
                  const sorted = header.column.getIsSorted();
                  return (
                    <th key={header.id} className="whitespace-nowrap">
                      {header.isPlaceholder ? null : canSort ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className="inline-flex items-center min-h-[28px] py-1 px-1.5 uppercase hover:text-[var(--text-main)] transition-colors font-mono font-semibold cursor-pointer"
                        >
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          {sorted === 'asc' ? ' ↑' : sorted === 'desc' ? ' ↓' : ''}
                        </button>
                      ) : (
                        <span className="inline-flex items-center min-h-[28px] py-1 px-1.5 uppercase font-mono font-semibold">
                          {flexRender(header.column.columnDef.header, header.getContext())}
                        </span>
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {pageRows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length}
                  className="text-center py-8 font-mono text-[10px] text-[var(--text-faint)]"
                >
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              pageRows.map((row) => (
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

      {showPagination && filteredCount > 0 && (
        <div
          {...(instrumentPaginationHooks ? { 'data-instrument-pagination': '' } : {})}
          className="px-3 sm:px-4 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-primary)] flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
        >
          <span>
            {startIndex}-{endIndex} of {filteredCount}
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
            <span
              {...(instrumentPaginationHooks ? { 'data-instrument-page-indicator': '' } : {})}
              className="px-1.5 text-[var(--text-main)]"
            >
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
    </div>
  );
}

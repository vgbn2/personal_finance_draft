import React, { useEffect, useMemo, useState } from 'react';
import { cn } from '../../lib/utils';
import { ShieldCheck, Calendar, Info, AlertTriangle, ShieldAlert } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { DataGrid, type DataGridColumn } from '../common/DataGrid';

interface AuditEvent {
  id: string;
  created_at: string;
  event_type: string;
  severity: 'info' | 'warn' | 'error' | 'critical';
  metadata: any;
}

export function AuditLogPanel() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [severityFilter, setSeverityFilter] = useState('all');

  const filteredEvents = useMemo(
    () => (severityFilter === 'all' ? events : events.filter((e) => e.severity === severityFilter)),
    [events, severityFilter],
  );

  const columns = useMemo<DataGridColumn<AuditEvent>[]>(
    () => [
      {
        accessorKey: 'created_at',
        header: 'Timestamp',
        cell: ({ row }) => (
          <span className="font-mono text-[10px] text-[var(--text-muted)] whitespace-nowrap tabular-nums">
            {new Date(row.original.created_at).toLocaleString()}
          </span>
        ),
      },
      {
        accessorKey: 'severity',
        header: 'Severity',
        cell: ({ row }) => (
          <span className="inline-flex items-center gap-1.5">
            {getSeverityIcon(row.original.severity)}
            <span className={cn('font-mono text-[10px] uppercase font-bold', getSeverityColor(row.original.severity))}>
              {row.original.severity}
            </span>
          </span>
        ),
      },
      {
        accessorKey: 'event_type',
        header: 'Event',
        cell: ({ row }) => (
          <span className={cn('font-mono text-xs font-bold tracking-wider uppercase', getSeverityColor(row.original.severity))}>
            [{row.original.event_type}]
          </span>
        ),
      },
      {
        id: 'metadata',
        enableSorting: false,
        header: 'Payload',
        cell: ({ row }) => (
          <span className="text-[var(--text-main)] whitespace-pre-wrap font-mono text-[11px]">
            {JSON.stringify(row.original.metadata)}
          </span>
        ),
      },
    ],
    [],
  );

  useEffect(() => {
    const fetchEvents = async () => {
      if (!supabase) {
        setLoading(false);
        return;
      }
      
      try {
        const { data, error } = await supabase
          .from('audit_events')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(100);
          
        if (error) throw error;
        setEvents(data || []);
      } catch (err) {
        console.error('Failed to fetch audit events', err);
      } finally {
        setLoading(false);
      }
    };

    fetchEvents();

    if (supabase) {
      const client = supabase;
      const channel = client.channel('audit_log_changes')
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'audit_events' }, (payload: { new: AuditEvent }) => {
          setEvents(prev => [payload.new as AuditEvent, ...prev].slice(0, 100));
        })
        .subscribe();

      return () => {
        client.removeChannel(channel);
      };
    }
  }, []);

  const getSeverityColor = (severity: string) => {
    switch (severity) {
      case 'info': return 'text-[var(--color-brand-cyan)]';
      case 'warn': return 'text-[var(--color-brand-amber)]';
      case 'error': return 'text-[var(--color-brand-red)]';
      case 'critical': return 'text-red-500 animate-pulse';
      default: return 'text-[var(--text-muted)]';
    }
  };

  const getSeverityIcon = (severity: string) => {
    switch (severity) {
      case 'info': return <Info className="w-4 h-4 text-[var(--color-brand-cyan)]" />;
      case 'warn': return <AlertTriangle className="w-4 h-4 text-[var(--color-brand-amber)]" />;
      case 'error': return <ShieldAlert className="w-4 h-4 text-[var(--color-brand-red)]" />;
      case 'critical': return <ShieldAlert className="w-4 h-4 text-red-500" />;
      default: return <Info className="w-4 h-4" />;
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-6 animate-in slide-in-from-bottom-2 duration-300">
      
      <div className="flex items-center justify-between bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-4 rounded-xl shadow-sm">
        <div className="flex flex-col">
          <span className="text-[10px] uppercase font-bold text-[var(--text-muted)] tracking-widest flex items-center gap-2">
            <ShieldCheck className="w-3 h-3" /> System Trace
          </span>
          <span className="font-heading text-sm font-bold text-[var(--text-main)]">
            Immutable Audit Ledger
          </span>
        </div>
      </div>

      <div className="flex-1 bg-slate-900 border border-slate-800 rounded-xl relative flex flex-col overflow-hidden shadow-sm">
        <div className="h-10 border-b border-slate-800 flex items-center px-5 gap-3 bg-slate-800/50 shrink-0 justify-between">
           <div className="flex items-center gap-2">
             <Calendar className="w-4 h-4 text-[var(--color-brand-green)]" />
             <span className="font-mono text-[10px] text-slate-400 tracking-widest uppercase">Chronological Event Stream</span>
           </div>
           <div className="flex items-center gap-2">
             <select
               aria-label="Filter audit severity"
               value={severityFilter}
               onChange={(e) => setSeverityFilter(e.target.value)}
               className="bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--text-main)] text-[10px] font-mono px-2 py-1"
             >
               <option value="all">All Severities</option>
               <option value="info">Info</option>
               <option value="warn">Warn</option>
               <option value="error">Error</option>
               <option value="critical">Critical</option>
             </select>
             <div className="w-2 h-2 rounded-full bg-[var(--color-brand-cyan)] animate-pulse shadow-[0_0_8px_var(--color-brand-cyan)]" />
           </div>
        </div>
        
        <div className="flex-1 p-0 overflow-y-auto">
          {loading ? (
            <div className="p-8 text-center font-mono text-[10px] text-[var(--text-faint)]">
              Hydrating audit ledger...
            </div>
          ) : !supabase ? (
            <div className="p-8 text-center font-mono text-[10px] text-[var(--text-faint)]">
              Local audit mode active. Audit events are recorded in local disk ledger.
            </div>
          ) : (
            <DataGrid
              data={filteredEvents}
              columns={columns}
              pageSize={25}
              getRowId={(row) => row.id}
              emptyMessage="No audit events found."
              paginationResetKey={severityFilter}
            />
          )}
        </div>
      </div>

    </div>
  );
}

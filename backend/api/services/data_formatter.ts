export interface TableRow<T = unknown> {
  label: string;
  value: T;
}

export interface StatusSummary {
  ok: boolean;
  degraded: boolean;
  type: string;
}

export function formatTableRow<T = unknown>(label: string, value: T): TableRow<T> {
  return {
    label,
    value,
  };
}

export function summarizeStatus(payload: { ok?: unknown; degraded?: unknown; type?: unknown } | null | undefined): StatusSummary {
  return {
    ok: Boolean(payload && payload.ok),
    degraded: Boolean(payload && payload.degraded),
    type: typeof payload?.type === 'string' && payload.type ? payload.type : 'unknown',
  };
}

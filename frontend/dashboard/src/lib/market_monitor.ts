export const MARKET_MONITOR_PAGE_SIZE = 100;
export const MARKET_MONITOR_MAX_ROWS = 100_000;
export const MARKET_MONITOR_STALE_AFTER_MS = 30_000;

const FRESHNESS_STATES = Object.freeze(['fresh', 'delayed', 'stale', 'missing', 'invalid'] as const);
const PROVIDER_STATES = Object.freeze(['reachable', 'degraded', 'unreachable', 'unknown'] as const);
const UPDATE_STATES = Object.freeze(['idle', 'queued', 'running', 'succeeded', 'failed'] as const);
const SORT_KEYS = new Set([
  'symbol',
  'value',
  'family',
  'provider',
  'observed_at',
  'age_ms',
  'freshness_state',
  'update_state',
]);

export interface MarketMonitorRow {
  instrument_id: string;
  symbol: string;
  display_name?: string | null;
  family: string;
  base_timeframe: string;
  provider: string;
  freshness_state: string;
  provider_state: string;
  update_state: string;
  value: number | null;
  age_ms: number | null;
  observed_at: string | null;
  currency_or_unit?: string | null;
  [key: string]: unknown;
}

export interface MarketMonitorPayload {
  ok: boolean;
  type: string;
  schema_version: number;
  generated_at: string;
  policy_version?: string;
  universe_policy_version?: string;
  counts: {
    price_bearing_total: number;
    configured_price_bearing_total: number;
    freshness: Record<string, number>;
    provider: Record<string, number>;
    update: Record<string, number>;
    [key: string]: unknown;
  };
  rows: MarketMonitorRow[];
  pagination?: {
    offset: number;
    returned: number;
    filtered_total: number;
    has_more: boolean;
  };
  degraded?: boolean;
  [key: string]: unknown;
}

export class MarketMonitorRequestError extends Error {
  code: string;

  constructor(code: string) {
    super(code);
    this.name = 'MarketMonitorRequestError';
    this.code = code;
  }
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function counterValue(counter: unknown, key: string): number | null {
  return plainObject(counter) && nonNegativeInteger(counter[key]) ? counter[key] : null;
}

function appendQuery(url: string, values: Record<string, string>): string {
  const separator = String(url).includes('?') ? '&' : '?';
  return `${url}${separator}${new URLSearchParams(values).toString()}`;
}

async function readPage(
  fetchImpl: typeof fetch,
  url: string,
  headers?: HeadersInit,
  signal?: AbortSignal,
): Promise<MarketMonitorPayload & { pagination: NonNullable<MarketMonitorPayload['pagination']> }> {
  let response: Response;
  try {
    response = await fetchImpl(url, { headers, signal });
  } catch (error) {
    if ((error as { name?: string })?.name === 'AbortError') throw error;
    throw new MarketMonitorRequestError('network_error');
  }
  if (response.status === 401 || response.status === 403) {
    throw new MarketMonitorRequestError('unauthorized');
  }
  if (!response.ok) throw new MarketMonitorRequestError('api_error');

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new MarketMonitorRequestError('malformed_response');
  }
  if (!plainObject(payload) || payload.ok !== true || !Array.isArray(payload.rows)) {
    throw new MarketMonitorRequestError('malformed_response');
  }
  if (!plainObject(payload.pagination)) {
    throw new MarketMonitorRequestError('malformed_response');
  }
  return payload as MarketMonitorPayload & { pagination: NonNullable<MarketMonitorPayload['pagination']> };
}

export async function fetchCompleteMarketMonitor({
  fetchImpl = fetch,
  url,
  headers,
  signal,
  pageSize = MARKET_MONITOR_PAGE_SIZE,
  maxRows = MARKET_MONITOR_MAX_ROWS,
}: {
  fetchImpl?: typeof fetch;
  url: string;
  headers?: HeadersInit;
  signal?: AbortSignal;
  pageSize?: number;
  maxRows?: number;
}) {
  if (typeof fetchImpl !== 'function' || typeof url !== 'string' || url.length === 0) {
    throw new TypeError('market monitor fetch requires a fetch implementation and URL');
  }
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MARKET_MONITOR_PAGE_SIZE) {
    throw new TypeError('market monitor page size is out of bounds');
  }
  if (!Number.isSafeInteger(maxRows) || maxRows < pageSize || maxRows > MARKET_MONITOR_MAX_ROWS) {
    throw new TypeError('market monitor row bound is out of bounds');
  }

  let firstPage: (MarketMonitorPayload & { pagination: NonNullable<MarketMonitorPayload['pagination']> }) | null = null;
  let offset = 0;
  const rows: MarketMonitorRow[] = [];

  while (true) {
    const page = await readPage(
      fetchImpl,
      appendQuery(url, { limit: String(pageSize), offset: String(offset) }),
      headers,
      signal,
    );
    const returned = page.pagination.returned;
    const filteredTotal = page.pagination.filtered_total;
    if (
      !nonNegativeInteger(returned)
      || !nonNegativeInteger(filteredTotal)
      || returned !== page.rows.length
      || page.pagination.offset !== offset
      || page.rows.length > pageSize
    ) {
      throw new MarketMonitorRequestError('malformed_pagination');
    }

    if (!firstPage) {
      firstPage = page;
    } else if (
      page.generated_at !== firstPage.generated_at
      || page.policy_version !== firstPage.policy_version
      || page.universe_policy_version !== firstPage.universe_policy_version
      || JSON.stringify(page.counts) !== JSON.stringify(firstPage.counts)
    ) {
      throw new MarketMonitorRequestError('snapshot_changed_during_pagination');
    }

    rows.push(...page.rows);
    if (rows.length > maxRows || filteredTotal > maxRows) {
      throw new MarketMonitorRequestError('response_too_large');
    }
    if (!page.pagination.has_more) {
      if (rows.length !== filteredTotal) {
        throw new MarketMonitorRequestError('malformed_pagination');
      }
      break;
    }
    if (page.rows.length === 0) {
      throw new MarketMonitorRequestError('malformed_pagination');
    }
    offset += page.rows.length;
  }

  return {
    ...firstPage,
    rows,
    pagination: {
      ...firstPage.pagination,
      offset: 0,
      returned: rows.length,
      filtered_total: rows.length,
      has_more: false,
    },
  };
}

function validRow(row: unknown): row is MarketMonitorRow {
  if (!plainObject(row)) return false;
  if (
    !row.instrument_id
    || !row.symbol
    || !row.family
    || !row.base_timeframe
    || !row.provider
    || !FRESHNESS_STATES.includes(row.freshness_state as (typeof FRESHNESS_STATES)[number])
    || !PROVIDER_STATES.includes(row.provider_state as (typeof PROVIDER_STATES)[number])
    || !UPDATE_STATES.includes(row.update_state as (typeof UPDATE_STATES)[number])
  ) {
    return false;
  }
  if (row.value !== null && (typeof row.value !== 'number' || !Number.isFinite(row.value) || row.value < 0)) return false;
  if (row.age_ms !== null && (typeof row.age_ms !== 'number' || !Number.isFinite(row.age_ms) || row.age_ms < 0)) return false;
  if (row.observed_at !== null && (typeof row.observed_at !== 'string' || !Number.isFinite(Date.parse(row.observed_at)))) return false;
  return true;
}

export function normalizeMarketMonitorPayload(payload: unknown, nowMs = Date.now()) {
  if (
    !plainObject(payload)
    || payload.ok !== true
    || payload.type !== 'market_monitor'
    || payload.schema_version !== 1
    || !plainObject(payload.counts)
    || !Array.isArray(payload.rows)
  ) {
    throw new MarketMonitorRequestError('malformed_response');
  }
  const generatedAtMs = Date.parse(String(payload.generated_at));
  if (!Number.isFinite(generatedAtMs) || !Number.isFinite(nowMs)) {
    throw new MarketMonitorRequestError('malformed_response');
  }

  const counts = payload.counts as Record<string, unknown>;
  const priceBearingTotal = counterValue(counts, 'price_bearing_total');
  const configuredTotal = counterValue(counts, 'configured_price_bearing_total');
  const freshnessRaw = Object.fromEntries(
    FRESHNESS_STATES.map((state) => [state, counterValue(counts.freshness, state)]),
  );
  const providerRaw = Object.fromEntries(
    PROVIDER_STATES.map((state) => [state, counterValue(counts.provider, state)]),
  );
  const updateRaw = Object.fromEntries(
    UPDATE_STATES.map((state) => [state, counterValue(counts.update, state)]),
  );
  if (
    priceBearingTotal === null
    || configuredTotal === null
    || Object.values(freshnessRaw).includes(null)
    || Object.values(providerRaw).includes(null)
    || Object.values(updateRaw).includes(null)
  ) {
    throw new MarketMonitorRequestError('malformed_response');
  }
  const freshness = freshnessRaw as Record<string, number>;
  const provider = providerRaw as Record<string, number>;
  const update = updateRaw as Record<string, number>;

  const validRows = payload.rows.filter(validRow);
  const malformedRows = payload.rows.length - validRows.length;
  const seenIds = new Set<string>();
  const rows = validRows.filter((row) => {
    if (seenIds.has(row.instrument_id)) return false;
    seenIds.add(row.instrument_id);
    return true;
  });
  const duplicateRows = validRows.length - rows.length;
  const freshnessTotal = Object.values(freshness).reduce((sum, value) => sum + value, 0);
  const providerTotal = Object.values(provider).reduce((sum, value) => sum + value, 0);
  const updateTotal = Object.values(update).reduce((sum, value) => sum + value, 0);
  const diagnostics: string[] = [];
  if (freshnessTotal !== priceBearingTotal) diagnostics.push('counter_mismatch');
  if (providerTotal !== priceBearingTotal) diagnostics.push('provider_counter_mismatch');
  if (updateTotal !== priceBearingTotal) diagnostics.push('update_counter_mismatch');
  if (configuredTotal < priceBearingTotal) diagnostics.push('configured_count_mismatch');
  if (payload.rows.length !== priceBearingTotal) diagnostics.push('row_count_mismatch');
  if (malformedRows > 0) diagnostics.push('malformed_rows');
  if (duplicateRows > 0) diagnostics.push('duplicate_rows');
  if (priceBearingTotal === 0) diagnostics.push('empty_universe');

  const snapshotAgeMs = Math.max(0, nowMs - generatedAtMs);
  const staleSnapshot = snapshotAgeMs > MARKET_MONITOR_STALE_AFTER_MS;
  if (staleSnapshot) diagnostics.push('stale_snapshot');

  return {
    ...(payload as MarketMonitorPayload),
    rows,
    counts: {
      ...payload.counts,
      freshness,
      provider,
      update,
    },
    generatedAtMs,
    snapshotAgeMs,
    staleSnapshot,
    malformedRows,
    duplicateRows,
    diagnostics,
    degraded: Boolean(payload.degraded || diagnostics.length > 0),
  };
}

function comparable(row: MarketMonitorRow, key: string): number | string | null {
  if (key === 'value' || key === 'age_ms') return (row[key] as number | null) ?? null;
  if (key === 'observed_at') return row.observed_at === null ? null : Date.parse(row.observed_at);
  return String(row[key] ?? '').toLowerCase();
}

export function filterAndSortMarketRows(
  rows: MarketMonitorRow[] | null | undefined,
  {
    query = '',
    family = 'all',
    freshness = 'all',
    sortKey = 'symbol',
    sortDirection = 'asc',
  }: {
    query?: string;
    family?: string;
    freshness?: string;
    sortKey?: string;
    sortDirection?: 'asc' | 'desc' | string;
  } = {},
): MarketMonitorRow[] {
  const safeRows = Array.isArray(rows) ? rows : [];
  const needle = String(query).trim().toLowerCase();
  const key = SORT_KEYS.has(sortKey) ? sortKey : 'symbol';
  const direction = sortDirection === 'desc' ? -1 : 1;
  return safeRows
    .filter((row) => (
      (family === 'all' || row.family === family)
      && (freshness === 'all' || row.freshness_state === freshness)
      && (
        needle.length === 0
        || String(row.symbol).toLowerCase().includes(needle)
        || String(row.display_name || '').toLowerCase().includes(needle)
        || String(row.provider).toLowerCase().includes(needle)
      )
    ))
    .slice()
    .sort((left, right) => {
      const a = comparable(left, key);
      const b = comparable(right, key);
      if (a === null && b === null) return String(left.instrument_id).localeCompare(String(right.instrument_id));
      if (a === null) return 1;
      if (b === null) return -1;
      const compared = typeof a === 'number' && typeof b === 'number'
        ? a - b
        : String(a).localeCompare(String(b));
      return compared === 0
        ? String(left.instrument_id).localeCompare(String(right.instrument_id))
        : compared * direction;
    });
}

export function formatMarketAge(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 'unknown';
  if (value < 1000) return '<1s';
  const seconds = Math.floor(value / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

export function formatMarketValue(row: { value?: number | null; currency_or_unit?: string | null } | null | undefined): string {
  if (typeof row?.value !== 'number' || !Number.isFinite(row.value)) return '—';
  const absolute = Math.abs(row.value);
  const maximumFractionDigits = absolute >= 1000 ? 2 : absolute >= 1 ? 4 : 8;
  const rendered = row.value.toLocaleString(undefined, { maximumFractionDigits });
  return row.currency_or_unit ? `${rendered} ${row.currency_or_unit}` : rendered;
}

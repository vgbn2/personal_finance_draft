
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
type CreateClientFn = (url: string, key: string, opts: Record<string, unknown>) => {
  from: (table: string) => { upsert: (rows: unknown[], opts: Record<string, unknown>) => Promise<{ error: Error | null }> };
};

function getCreateClient(): CreateClientFn | null {
  try {
    return (require('@supabase/supabase-js') as { createClient?: CreateClientFn }).createClient ?? null;
  } catch {
    return null;
  }
}

require('../../services/runtime/env.ts');

const SUPABASE_URL =
  process.env.SOVEREIGN_SUPABASE_URL ||
  process.env.SUPABASE_URL ||
  '';

const SUPABASE_SECRET_KEY =
  process.env.SOVEREIGN_SUPABASE_SECRET_KEY ||
  process.env.SOVEREIGN_SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  '';

const MACRO_SERIES_UNITS: Readonly<Record<string, string>> = {
  CPI: 'index_points',
  PPI: 'index_points',
  US02YIELD: 'percent',
  NFP: 'count',
  ADP: 'count',
  JOLTS: 'count',
  JOBLESS_CLAIMS: 'count',
  UNEMPLOYMENT_RATE: 'percent',
  GDP: 'level',
  RETAIL_SALES: 'level',
  CONSUMER_CONFIDENCE: 'index_points',
};

export interface MacroObservationRow {
  family: string;
  series: string;
  source: string;
  observed_at: string | null;
  period_end: string | null;
  released_at: string | null;
  available_at: string | null;
  ingested_at: string;
  vintage: string | null;
  revision_id: string;
  point_in_time_eligible: boolean;
  value: number | null;
  normalized_value: number | null;
  unit: string;
  normalization_method: string;
  metadata: Record<string, unknown>;
}

function isConfigured(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_SECRET_KEY && getCreateClient());
}

function signedLog1p(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  if (value === 0) return 0;
  return Math.sign(value) * Math.log1p(Math.abs(value));
}

function normalizeObservedAt(record: Record<string, unknown>): string | null {
  const raw = record.period_end || record.timestamp || record.observed_at || null;
  if (!raw) return null;
  const date = new Date(raw as string | number | Date);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function normalizeTimestamp(value: unknown): string | null {
  if (!value) return null;
  const date = new Date(value as string | number | Date);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function macroRevisionId({ source, series, periodEnd, availableAt, vintage }: {
  source?: string | null;
  series?: string | null;
  periodEnd?: string | null;
  availableAt?: string | null;
  vintage?: string | null;
}): string | null {
  if (!source || !series || !periodEnd || !availableAt) return null;
  return [source, series, periodEnd, availableAt, vintage || 'initial'].join(':');
}

function normalizeMacroObservation(record: Record<string, unknown>): MacroObservationRow {
  const series = String(record.series || record.symbol || '').trim();
  const observedAt = normalizeObservedAt(record);
  const rawValue = Number(record.value ?? record.close);
  const unit = MACRO_SERIES_UNITS[series] || 'level';
  const periodEnd = normalizeObservedAt(record);
  const releasedAt = normalizeTimestamp(record.released_at || record.release_date);
  const availableAt = normalizeTimestamp(record.available_at || record.realtime_start);
  const ingestedAt = normalizeTimestamp(record.ingested_at) || new Date().toISOString();
  const vintage = record.vintage == null ? null : String(record.vintage);
  const pointInTimeEligible = Boolean(
    periodEnd && releasedAt && availableAt
    && Date.parse(availableAt) >= Date.parse(releasedAt)
    && Date.parse(ingestedAt) >= Date.parse(availableAt),
  );
  const revisionId = pointInTimeEligible
    ? String(record.revision_id || macroRevisionId({
      source: String(record.source || record.provider || 'fred'),
      series,
      periodEnd,
      availableAt,
      vintage,
    }))
    : `legacy:${String(record.source || record.provider || 'fred')}:${series}:${periodEnd || 'unknown'}`;

  return {
    family: 'macro',
    series,
    source: String(record.source || record.provider || 'fred'),
    observed_at: observedAt,
    period_end: periodEnd,
    released_at: releasedAt,
    available_at: availableAt,
    ingested_at: ingestedAt,
    vintage,
    revision_id: revisionId,
    point_in_time_eligible: pointInTimeEligible,
    value: Number.isFinite(rawValue) ? rawValue : null,
    normalized_value: Number.isFinite(rawValue) ? signedLog1p(rawValue) : null,
    unit,
    normalization_method: 'signed_log1p',
    metadata: record,
  };
}

function buildMacroObservationRows(records: unknown): MacroObservationRow[] {
  const list = Array.isArray(records) ? records : [records];
  return list
    .filter((record): record is Record<string, unknown> => (
      Boolean(record)
      && typeof record === 'object'
      && ((record as Record<string, unknown>).family === 'macro' || (record as Record<string, unknown>).family === 'pmi')
      && Boolean((record as Record<string, unknown>).series || (record as Record<string, unknown>).symbol)
    ))
    .map(normalizeMacroObservation)
    .filter((record) => Boolean(record.observed_at) && Number.isFinite(record.value));
}

function selectMacroObservationsAsOf(records: unknown, asOf: unknown): MacroObservationRow[] {
  const decisionAt = normalizeTimestamp(asOf);
  if (!decisionAt) throw new TypeError('asOf must be a valid timestamp');
  const decisionMs = Date.parse(decisionAt);
  const selected = new Map<string, MacroObservationRow>();

  for (const record of buildMacroObservationRows(records)) {
    if (!record.point_in_time_eligible
      || !record.available_at
      || Date.parse(record.available_at) > decisionMs
      || Date.parse(record.ingested_at) > decisionMs) continue;
    const key = `${record.family}:${record.series}:${record.period_end}`;
    const current = selected.get(key);
    const currentAvailableMs = current && current.available_at ? Date.parse(current.available_at) : -Infinity;
    const recordAvailableMs = Date.parse(record.available_at);
    const newerAvailability = recordAvailableMs > currentAvailableMs;
    const sameAvailabilityNewerIngest = current
      && recordAvailableMs === currentAvailableMs
      && Date.parse(record.ingested_at) > Date.parse(current.ingested_at);
    if (!current || newerAvailability || sameAvailabilityNewerIngest) {
      selected.set(key, record);
    }
  }

  return [...selected.values()].sort((left, right) => {
    const seriesOrder = left.series.localeCompare(right.series);
    return seriesOrder || Date.parse(left.period_end || '') - Date.parse(right.period_end || '');
  });
}

function chunkRows<T>(rows: T[], size: number): T[][] {
  const output: T[][] = [];
  for (let index = 0; index < rows.length; index += size) {
    output.push(rows.slice(index, index + size));
  }
  return output;
}

async function saveMacroObservations(records: unknown, options: { batchSize?: number; table?: string } = {}) {
  const rows = buildMacroObservationRows(records);
  const batchSize = Math.max(1, Number(options.batchSize) || 250);

  if (!rows.length) {
    return {
      configured: isConfigured(),
      skipped: true,
      written: 0,
      records: 0,
      units: {},
    };
  }

  if (!isConfigured()) {
    return {
      configured: false,
      skipped: true,
      written: 0,
      records: rows.length,
      units: rows.reduce<Record<string, number>>((acc, row) => {
        acc[row.unit] = (acc[row.unit] || 0) + 1;
        return acc;
      }, {}),
    };
  }

  const createClient = getCreateClient()!;
  const supabase = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  let written = 0;
  for (const batch of chunkRows(rows, batchSize)) {
    const { error } = await supabase
      .from(options.table || 'macro_observations')
      .upsert(batch, { onConflict: 'revision_id' });

    if (error) {
      throw new Error(`macro_observations write failed: ${error.message}`);
    }

    written += batch.length;
  }

  return {
    configured: true,
    skipped: false,
    written,
    records: rows.length,
    units: rows.reduce<Record<string, number>>((acc, row) => {
      acc[row.unit] = (acc[row.unit] || 0) + 1;
      return acc;
    }, {}),
  };
}

export { MACRO_SERIES_UNITS, buildMacroObservationRows, isConfigured, normalizeMacroObservation, macroRevisionId, saveMacroObservations, selectMacroObservationsAsOf, signedLog1p };

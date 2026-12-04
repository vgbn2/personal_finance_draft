
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const fs = require('node:fs');
const path = require('node:path');
const {
  TsIndexIntegrityError,
  TsIndexRetryError,
  tsWriteLockPath,
  mergeWriteBin,
  writeTsIndex,
  readTsIndex,
  readLatestTsRecord,
  readTsIndexSince,
  atomicTempPath,
} = require('../../../data/storage/ts_index_storage.ts');

const OHLCV_FAMILIES = new Set(['equities', 'indices', 'commodities', 'crypto', 'fx', 'prediction_market']);
const SCALAR_VALUE_FAMILIES = new Set(['pmi', 'macro', 'macro_alt', 'sentiment', 'breadth', 'prediction_market']);
const FRESHNESS_RULES_MS = {
  equities: {
    '1m': 96 * 60 * 60 * 1000,
    '5m': 96 * 60 * 60 * 1000,
    '15m': 96 * 60 * 60 * 1000,
    '30m': 96 * 60 * 60 * 1000,
    '1h': 96 * 60 * 60 * 1000,
    '4h': 48 * 60 * 60 * 1000,
    '1d': 72 * 60 * 60 * 1000,
    '1w': 14 * 24 * 60 * 60 * 1000,
    '1mo': 60 * 24 * 60 * 60 * 1000,
  },
  indices: {
    '5m': 96 * 60 * 60 * 1000,
    '15m': 96 * 60 * 60 * 1000,
    '30m': 96 * 60 * 60 * 1000,
    '1h': 96 * 60 * 60 * 1000,
    '4h': 48 * 60 * 60 * 1000,
    '1d': 72 * 60 * 60 * 1000,
    '1w': 14 * 24 * 60 * 60 * 1000,
    '1mo': 60 * 24 * 60 * 60 * 1000,
  },
  commodities: {
    '5m': 6 * 60 * 60 * 1000,
    '15m': 12 * 60 * 60 * 1000,
    '30m': 12 * 60 * 60 * 1000,
    '1h': 24 * 60 * 60 * 1000,
    '4h': 48 * 60 * 60 * 1000,
    '1d': 72 * 60 * 60 * 1000,
    '1w': 14 * 24 * 60 * 60 * 1000,
    '1mo': 60 * 24 * 60 * 60 * 1000,
  },
  crypto: {
    '1m': 2 * 60 * 60 * 1000,
    '5m': 3 * 60 * 60 * 1000,
    '15m': 6 * 60 * 60 * 1000,
    '30m': 12 * 60 * 60 * 1000,
    '1h': 24 * 60 * 60 * 1000,
    '4h': 48 * 60 * 60 * 1000,
    '1d': 72 * 60 * 60 * 1000,
    '1w': 14 * 24 * 60 * 60 * 1000,
    '1mo': 60 * 24 * 60 * 60 * 1000,
  },
  fx: {
    tick: 6 * 60 * 60 * 1000,
    '1m': 6 * 60 * 60 * 1000,
    '5m': 6 * 60 * 60 * 1000,
    '15m': 12 * 60 * 60 * 1000,
    '30m': 12 * 60 * 60 * 1000,
    '1h': 24 * 60 * 60 * 1000,
    '4h': 48 * 60 * 60 * 1000,
    '1d': 72 * 60 * 60 * 1000,
    '1w': 14 * 24 * 60 * 60 * 1000,
    '1mo': 60 * 24 * 60 * 60 * 1000,
    default: 72 * 60 * 60 * 1000,
  },
  pmi: { default: 45 * 24 * 60 * 60 * 1000 },
  macro: { default: 180 * 24 * 60 * 60 * 1000 },
  macro_alt: { default: 60 * 24 * 60 * 60 * 1000 },
  breadth: { default: 2 * 24 * 60 * 60 * 1000 },
  sentiment: { default: 2 * 24 * 60 * 60 * 1000 },
  onchain: { default: 2 * 24 * 60 * 60 * 1000 },
  crypto_tx: { default: 2 * 24 * 60 * 60 * 1000 },
  prediction_market: {
    '1m': 30 * 60 * 1000,
    '5m': 60 * 60 * 1000,
    '15m': 2 * 60 * 60 * 1000,
    '30m': 3 * 60 * 60 * 1000,
    '1h': 6 * 60 * 60 * 1000,
    '4h': 12 * 60 * 60 * 1000,
    '1d': 24 * 60 * 60 * 1000,
    '1w': 7 * 24 * 60 * 60 * 1000,
    '1mo': 30 * 24 * 60 * 60 * 1000,
    default: 7 * 24 * 60 * 60 * 1000,
  },
  weather: { default: 7 * 24 * 60 * 60 * 1000 },
  flight: { default: 2 * 24 * 60 * 60 * 1000 },
  holdings: { default: 30 * 24 * 60 * 60 * 1000 },
  reserves: { default: 900 * 24 * 60 * 60 * 1000 },
  satellite_nrt: { default: 2 * 24 * 60 * 60 * 1000 },
  cargo: { default: 2 * 24 * 60 * 60 * 1000 },
};

const PROVIDER_TRUST = {
  fred: 0.95,
  ecb: 0.95,
  world_bank: 0.95,
  sec: 0.95,
  spglobal: 0.95,
  kalshi: 0.92,
  binance: 0.9,
  coinbase: 0.9,
  opensky: 0.88,
  nasa_power: 0.88,
  alternative_me: 0.75,
  yahoo: 0.72,
  frankfurter: 0.78,
  fxapi: 0.78,
  blockchair: 0.8,
  default: 0.7,
};

const FAMILY_START_DATES = {
  crypto: '2009-01-03T00:00:00.000Z',
};

const PROVIDER_START_DATES = {
  binance: '2017-07-14T00:00:00.000Z',
  coinbase: '2012-06-01T00:00:00.000Z',
};

const LOWER_TIMEFRAMES = new Set(['tick', '1m', '5m', '15m', '30m', '1h', '4h']);
const DAILY_OR_ABOVE_TIMEFRAMES = new Set(['1d', '1w', '1mo']);

export interface MarketRecord {
  family?: string;
  provider?: string;
  source?: string;
  provenance?: string;
  symbol?: string;
  underlying?: string;
  series?: string;
  location?: string;
  region?: string;
  country?: string;
  chain?: string;
  metric?: string;
  timeframe?: string;
  quote_type?: string;
  component?: string;
  option_type?: string;
  timestamp?: string;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  price?: number;
  last?: number;
  value?: number;
  bid?: number;
  ask?: number;
  volume?: number;
  volume_24h?: number;
  volume_fp?: number | string;
  volume_24h_fp?: number | string;
  open_interest?: number;
  open_interest_fp?: number | string;
  count_fp?: number | string;
  derived_from_timeframe?: string;
  source_timeframe?: string;
  base_timeframe?: string;
  temperature?: number;
  temperature_max?: number;
  temperature_min?: number;
  precipitation?: number;
  wind_speed?: number;
  solar_radiation?: number;
  [key: string]: unknown;
}

export interface ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  key: string;
  family: string;
  message: string;
}

export interface ValidationFamilyStats {
  records: number;
  errors: number;
  warnings: number;
}

export interface ValidationReport {
  ok: boolean;
  mode: string;
  fetched_at: string | null;
  total_records: number;
  usable_records: number;
  rejected_records: number;
  counts: { error: number; warning: number };
  by_family: Record<string, ValidationFamilyStats>;
  rejected_keys: string[];
  issues: ValidationIssue[];
  provider_errors: unknown[];
  reject_stale: boolean;
  freshness: { stale_records: number; issues: number };
  reliability: { samples: Array<{ key: string; family: string; provider: string; symbol: string; score: number }> };
}

export interface MarketSnapshot {
  mode?: string;
  fetched_at?: string | null;
  sources?: MarketRecord[];
  errors?: Array<Record<string, unknown>>;
  backfill_windows?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isValidTimestamp(value: unknown): value is string {
  return typeof value === 'string' &&
    value.length > 0 &&
    !value.includes('undefined') &&
    Number.isFinite(Date.parse(value));
}

function familyFreshnessThresholdMs(record: MarketRecord): number | null {
  const family = record.family || 'unknown';
  const timeframe = record.timeframe || 'default';
  const rules = (FRESHNESS_RULES_MS as Record<string, Record<string, number> | undefined>)[family];
  if (!rules) return null;
  return rules[timeframe] || rules.default || null;
}

function recencyScore(ageMs: number | null, thresholdMs: number | null): number | null {
  if (ageMs === null || thresholdMs === null || !Number.isFinite(ageMs) || !Number.isFinite(thresholdMs) || thresholdMs <= 0) return null;
  if (ageMs <= thresholdMs) return 1;
  return Math.max(0, thresholdMs / ageMs);
}

function providerTrustScore(provider?: string): number {
  const trustMap = PROVIDER_TRUST as Record<string, number>;
  return trustMap[provider || 'default'] ?? PROVIDER_TRUST.default;
}

function liquidityScore(record: MarketRecord): number | null {
  const candidates = [
    record.volume,
    record.volume_24h,
    record.volume_fp,
    record.volume_24h_fp,
    record.open_interest,
    record.open_interest_fp,
    record.count_fp,
  ];
  const numeric = candidates
    .map((value) => (typeof value === 'string' ? Number(value) : value))
    .find((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0);
  if (numeric === undefined || !Number.isFinite(numeric)) return null;
  return Math.max(0, Math.min(1, Math.log10(1 + numeric) / 6));
}

function sourceReliabilityScore(record: MarketRecord, fetchedAt: string | null) {
  const thresholdMs = familyFreshnessThresholdMs(record);
  const timestampMs = Date.parse(record.timestamp || '');
  const fetchedMs = Date.parse(fetchedAt || '');
  const ageMs = Number.isFinite(timestampMs) && Number.isFinite(fetchedMs) ? Math.max(0, fetchedMs - timestampMs) : null;
  const recency = ageMs !== null
    ? (recencyScore(ageMs, thresholdMs || 24 * 60 * 60 * 1000) ?? 0.5)
    : 0.5;
  const trust = providerTrustScore(record.provider);
  const liquidity = liquidityScore(record);
  const weightedLiquidity = liquidity === null ? 0.5 : liquidity;
  const score = (recency * 0.5) + (trust * 0.3) + (weightedLiquidity * 0.2);
  return {
    score: Math.max(0, Math.min(1, score)),
    age_ms: ageMs,
    threshold_ms: thresholdMs,
    recency_score: recency,
    provider_trust: trust,
    liquidity_score: liquidity,
  };
}

function recordKey(record: MarketRecord, index: number): string {
  return [
    record.family || 'unknown',
    record.provider || 'unknown',
    record.symbol || record.underlying || record.series || record.location || record.region || record.country || record.chain || record.metric || 'unknown',
    record.timeframe || record.component || record.metric || record.option_type || 'point',
    record.timestamp || `index_${index}`,
  ].join(':');
}

function addIssue(
  report: ValidationReport,
  severity: 'error' | 'warning',
  code: string,
  record: MarketRecord,
  index: number,
  message: string,
): void {
  const issue: ValidationIssue = {
    severity,
    code,
    key: recordKey(record, index),
    family: record.family || 'unknown',
    message,
  };
  report.issues.push(issue);
  report.counts[severity] += 1;
  const famStats = report.by_family[issue.family] || { records: 0, errors: 0, warnings: 0 };
  report.by_family[issue.family] = famStats;
  famStats[severity === 'error' ? 'errors' : 'warnings'] += 1;
  if (severity === 'error') {
    report.rejected_keys.push(issue.key);
  }
}

function addFreshnessIssue(
  report: ValidationReport,
  severity: 'error' | 'warning',
  code: string,
  record: MarketRecord,
  index: number,
  message: string,
): void {
  addIssue(report, severity, code, record, index, message);
  report.freshness.issues += 1;
  if (severity === 'error') {
    report.freshness.stale_records += 1;
  }
}

function validatePoint(record: MarketRecord, report: ValidationReport, index: number): void {
  if (!isFiniteNumber(record.close) && !isFiniteNumber(record.price) && !isFiniteNumber(record.last) && !isFiniteNumber(record.value)) {
    addIssue(report, 'error', 'invalid_price', record, index, `Point/tick record must have a valid non-negative close, price, value, or last field`);
  }
  if (isFiniteNumber(record.close) && record.close < 0) {
    addIssue(report, 'error', 'invalid_price', record, index, `Point close must be non-negative`);
  }
  if (isFiniteNumber(record.bid) && record.bid < 0) {
    addIssue(report, 'error', 'invalid_price', record, index, `Point bid must be non-negative`);
  }
  if (isFiniteNumber(record.ask) && record.ask < 0) {
    addIssue(report, 'error', 'invalid_price', record, index, `Point ask must be non-negative`);
  }
}

function validateOhlcv(record: MarketRecord, report: ValidationReport, index: number): void {
  const isPoint = ['point', 'tick'].includes(record.timeframe || record.quote_type || 'point');
  if (isPoint || ('value' in record && !('open' in record))) {
    return validatePoint(record, report, index);
  }

  for (const field of ['open', 'high', 'low', 'close']) {
    const val = record[field];
    if (!isFiniteNumber(val) || val < 0) {
      addIssue(report, 'error', 'invalid_price', record, index, `OHLCV field ${field} must be a non-negative number`);
    }
  }
  if (isFiniteNumber(record.volume) && record.volume < 0) {
    addIssue(report, 'error', 'invalid_volume', record, index, 'volume must not be negative');
  }
  if (
    isFiniteNumber(record.high) &&
    isFiniteNumber(record.low) &&
    isFiniteNumber(record.open) &&
    isFiniteNumber(record.close) &&
    (record.high < record.low || record.high < record.open || record.high < record.close || record.low > record.open || record.low > record.close)
  ) {
    addIssue(report, 'error', 'bad_ohlc_ordering', record, index, 'OHLC ordering is internally inconsistent');
  }
}

function normalizedProviderName(record: MarketRecord): string {
  return String(record.provider || record.source || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
}

function sourceLabel(record: MarketRecord): string {
  return String(record.source || record.provider || record.provenance || '').toLowerCase();
}

function isLowerTimeframe(record: MarketRecord): boolean {
  return LOWER_TIMEFRAMES.has(record.timeframe || '');
}

function derivedFromTimeframe(record: MarketRecord): string {
  return String(
    record.derived_from_timeframe ||
    record.source_timeframe ||
    record.base_timeframe ||
    '',
  ).toLowerCase();
}

function providerStartDate(record: MarketRecord): string | null {
  const name = normalizedProviderName(record);
  for (const [provider, start] of Object.entries(PROVIDER_START_DATES)) {
    if (name.includes(provider)) return start;
  }
  return null;
}

function addTemporalProvenanceIssues(record: MarketRecord, report: ValidationReport, index: number): void {
  const timestampMs = Date.parse(record.timestamp || '');
  if (!Number.isFinite(timestampMs)) return;

  const familyStart = (FAMILY_START_DATES as Record<string, string | undefined>)[record.family || 'unknown'];
  if (familyStart && timestampMs < Date.parse(familyStart)) {
    addIssue(
      report,
      'error',
      'before_family_inception',
      record,
      index,
      `record timestamp predates ${record.family} inception floor ${familyStart}`,
    );
  }

  const providerStart = providerStartDate(record);
  if (providerStart && timestampMs < Date.parse(providerStart)) {
    addIssue(
      report,
      'error',
      'before_provider_history',
      record,
      index,
      `record timestamp predates provider history floor ${providerStart}`,
    );
  }

  const label = sourceLabel(record);
  const derivedFrom = derivedFromTimeframe(record);
  if (
    isLowerTimeframe(record) &&
    (
      label.includes('synthetic') ||
      label.includes('deconstruct') ||
      label.includes('daily_aggregate') ||
      DAILY_OR_ABOVE_TIMEFRAMES.has(derivedFrom) ||
      // 5m rollups are synthetic ONLY when not provably aggregated from a native
      // sub-daily base. A 'rollup-from-5m' identity passthrough (derived_from_timeframe
      // in LOWER_TIMEFRAMES) is native Yahoo 5m and must remain storable; legacy
      // untagged 5m rollups (no sub-daily provenance) stay rejected.
      ((record.timeframe || '') === '5m' && label.includes('rollup') && !LOWER_TIMEFRAMES.has(derivedFrom))
    )
  ) {
    addIssue(
      report,
      'error',
      'synthetic_lower_timeframe',
      record,
      index,
      derivedFrom
        ? `lower-timeframe bar is derived from ${derivedFrom} history and must not be treated as live history`
        : 'lower-timeframe bar is synthetic/deconstructed and must not be treated as live history',
    );
  } else if (isLowerTimeframe(record) && label.includes('rollup')) {
    addIssue(
      report,
      'warning',
      'rollup_lower_timeframe',
      record,
      index,
      'lower-timeframe bar uses rollup provenance; verify it was aggregated from native lower-timeframe data',
    );
  }
}

function hasOhlcvShape(record: MarketRecord): boolean {
  return ['open', 'high', 'low', 'close'].some((field) => Object.prototype.hasOwnProperty.call(record, field));
}

function validateScalar(record: MarketRecord, report: ValidationReport, index: number): void {
  if (!isFiniteNumber(record.value)) {
    addIssue(report, 'error', 'missing_value', record, index, 'scalar market or macro record must include a finite value');
  }
}

function validateWeather(record: MarketRecord, report: ValidationReport, index: number): void {
  for (const field of ['temperature', 'temperature_max', 'temperature_min', 'precipitation', 'wind_speed', 'solar_radiation']) {
    if (Object.prototype.hasOwnProperty.call(record, field) && !isFiniteNumber(record[field])) {
      addIssue(report, 'error', 'missing_weather_metric', record, index, `weather field ${field} must include a finite value`);
    }
  }
}

function validateSourceRecord(record: MarketRecord, report: ValidationReport, index: number, seen: Set<string>): void {
  const family = record.family || 'unknown';
  const famStats = report.by_family[family] || { records: 0, errors: 0, warnings: 0 };
  report.by_family[family] = famStats;
  famStats.records += 1;

  if (!isValidTimestamp(record.timestamp)) {
    addIssue(report, 'error', 'invalid_timestamp', record, index, 'timestamp must be a valid known-at-time timestamp');
  }

  const key = recordKey(record, index);
  if (seen.has(key)) {
    addIssue(report, 'warning', 'duplicate_record', record, index, 'duplicate source identity and timestamp');
  }
  seen.add(key);

  if (family === 'prediction_market' && hasOhlcvShape(record)) {
    validateOhlcv(record, report, index);
  } else if (family !== 'prediction_market' && OHLCV_FAMILIES.has(family)) {
    validateOhlcv(record, report, index);
  } else if (SCALAR_VALUE_FAMILIES.has(family)) {
    validateScalar(record, report, index);
  } else if (family === 'weather') {
    validateWeather(record, report, index);
  }

  addTemporalProvenanceIssues(record, report, index);

  const freshness = sourceReliabilityScore(record, report.fetched_at);
  if (Number.isFinite(freshness.score)) {
    report.reliability.samples.push({
      key,
      family,
      provider: record.provider || 'unknown',
      symbol: record.symbol || record.underlying || record.series || record.location || record.region || record.country || record.chain || record.metric || 'unknown',
      score: Number(freshness.score.toFixed(3)),
    });
  }

  if (freshness.age_ms !== null && freshness.threshold_ms !== null && freshness.age_ms > freshness.threshold_ms) {
    addFreshnessIssue(
      report,
      report.reject_stale ? 'error' : 'warning',
      'stale_record',
      record,
      index,
      `record age ${Math.round(freshness.age_ms / 60000)}m exceeds freshness threshold ${Math.round(freshness.threshold_ms / 60000)}m`,
    );
  }
}

function isHistoricalMode(mode: string): boolean {
  return ['provider_history', 'backtest_history', 'ts_index', 'merged_history', 'sample'].includes(mode);
}

function formatDecimal(value: unknown): unknown {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number(value.toFixed(3));
  }
  return value;
}

function validateSnapshot(snapshot: MarketSnapshot | null | undefined, options: { rejectStale?: boolean } = {}) {
  const sourceSnapshot: MarketSnapshot = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const mode = sourceSnapshot.mode || 'unknown';
  const rejectStale = options.rejectStale !== undefined ? Boolean(options.rejectStale) : !isHistoricalMode(mode);
  const report: ValidationReport = {
    ok: true,
    mode,
    fetched_at: sourceSnapshot.fetched_at || null,
    total_records: Array.isArray(sourceSnapshot.sources) ? sourceSnapshot.sources.length : 0,
    usable_records: 0,
    rejected_records: 0,
    counts: { error: 0, warning: 0 },
    by_family: {},
    rejected_keys: [],
    issues: [],
    provider_errors: Array.isArray(sourceSnapshot.errors) ? sourceSnapshot.errors : [],
    reject_stale: rejectStale,
    freshness: { stale_records: 0, issues: 0 },
    reliability: { samples: [] },
  };

  if (!Array.isArray(sourceSnapshot.sources)) {
    addIssue(report, 'error', 'missing_sources', {}, 0, 'snapshot.sources must be an array');
    report.ok = false;
    return { report, usableSources: [] };
  }

  const seen = new Set<string>();
  sourceSnapshot.sources.forEach((record, index) => validateSourceRecord(record, report, index, seen));

  const rejected = new Set(report.rejected_keys);
  const usableSources = sourceSnapshot.sources
    .filter((record, index) => !rejected.has(recordKey(record, index)))
    .map(record => {
      const formatted: MarketRecord = { ...record };
      for (const [key, value] of Object.entries(formatted)) {
        formatted[key] = formatDecimal(value);
      }
      return formatted;
    });

  report.usable_records = usableSources.length;
  report.rejected_records = sourceSnapshot.sources.length - usableSources.length;
  report.ok = report.counts.error === 0 && report.provider_errors.length === 0;

  return { report, usableSources };
}

function readSnapshot(inputPath: string, options: { family?: string } = {}): MarketSnapshot | null {
  if (!fs.existsSync(inputPath)) return null;
  const family = options.family ? String(options.family).trim() : null;

  if (fs.statSync(inputPath).isDirectory()) {
    if (family) {
      const familyPath = path.join(inputPath, family, 'backtest_history.json');
      if (!fs.existsSync(familyPath)) return null;
      try {
        const snapshot = JSON.parse(fs.readFileSync(familyPath, 'utf8')) as MarketSnapshot;
        return {
          ...snapshot,
          mode: snapshot.mode || 'backtest_history',
          loaded_family: family,
        };
      } catch (error) {
        return null;
      }
    }

    // Recursive merge of all backtest_history.json files
    const snapshot: MarketSnapshot & {
      sources: MarketRecord[];
      errors: Array<Record<string, unknown>>;
      backfill_windows: Array<Record<string, unknown>>;
      mode: string;
    } = { sources: [], errors: [], backfill_windows: [], mode: 'merged_history' };
    const files: string[] = [];
    const scan = (dir: string) => {
      fs.readdirSync(dir).forEach((file: string) => {
        const full = path.join(dir, file);
        if (fs.statSync(full).isDirectory()) scan(full);
        else if (file === 'backtest_history.json') files.push(full);
      });
    };
    scan(inputPath);

    files.forEach(f => {
      try {
        const part = JSON.parse(fs.readFileSync(f, 'utf8')) as MarketSnapshot;
        if (part.sources) for (const s of part.sources) snapshot.sources.push(s);
        if (part.errors) for (const e of part.errors) snapshot.errors.push(e);
        if (part.backfill_windows) for (const w of part.backfill_windows) snapshot.backfill_windows.push(w);
        if (part.fetched_at && (!snapshot.fetched_at || part.fetched_at > snapshot.fetched_at)) {
          snapshot.fetched_at = part.fetched_at;
        }
      } catch (e) { /* ignore corrupt parts */ }
    });
    return snapshot;
  }

  try {
    return JSON.parse(fs.readFileSync(inputPath, 'utf8')) as MarketSnapshot;
  } catch (error) {
    return null;
  }
}

function mergeSnapshots(base: MarketSnapshot | null | undefined, update: MarketSnapshot | null | undefined) {
  if (!base || !Array.isArray(base.sources)) return update;
  if (!update || !Array.isArray(update.sources)) return base;

  const merged: MarketSnapshot = { ...update };
  const seen = new Map<string, MarketRecord>();

  // Load existing records into the map
  base.sources.forEach((record, index) => {
    seen.set(recordKey(record, index), record);
  });

  // Overwrite or add new records
  update.sources.forEach((record, index) => {
    seen.set(recordKey(record, index), record);
  });

  merged.sources = Array.from(seen.values()).sort((a, b) => {
    const ta = a.timestamp || '';
    const tb = b.timestamp || '';
    if (ta < tb) return -1;
    if (ta > tb) return 1;
    return 0;
  });

  const uniqueBy = <T>(items: T[] | undefined, keyFn: (item: T) => string): T[] => {
    const seenItems = new Map<string, T>();
    for (const item of items || []) {
      seenItems.set(keyFn(item), item);
    }
    return Array.from(seenItems.values());
  };

  const isHistoricalMerge = ['backtest_history', 'merged_history'].includes(base.mode || '') || ['backtest_history', 'merged_history'].includes(update.mode || '');

  // Keep historical diagnostics additive so repeated backfills don't erase prior context.
  // Live refreshes still prefer the current attempt's provider error set.
  merged.errors = isHistoricalMerge
    ? uniqueBy([...(base.errors || []), ...(update.errors || [])], (item) => [
        item.family || 'unknown',
        item.provider || 'unknown',
        item.symbol || item.series || item.metric || 'unknown',
        item.message || '',
        item.code || '',
      ].join(':'))
    : (update.errors || []);

  merged.backfill_windows = uniqueBy([...(base.backfill_windows || []), ...(update.backfill_windows || [])], (item) => [
    item.family || 'unknown',
    item.symbol || 'unknown',
    item.timeframe || 'unknown',
    item.days || item.requested_window || 'unknown',
    item.actual_window || '',
  ].join(':'));

  return merged;
}

function renameWithRetry(src: string, dest: string, retries: number = 5, delayMs: number = 50): void {
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (error: unknown) {
      if (attempt === retries - 1) throw error;
      if ((error as { code?: string } | null)?.code === 'ENOENT') {
        try { fs.mkdirSync(path.dirname(dest), { recursive: true }); } catch (_) { /* retry below */ }
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
  }
}

function writeJson(outputPath: string, payload: unknown): void {
  const tempPath = atomicTempPath(outputPath);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  // Only plain objects get the streaming "sources" fast path below — arrays (e.g.
  // execution_memory's [[id, ts], ...] format) and primitives go through plain
  // JSON.stringify so their shape on disk is unchanged.
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    fs.writeFileSync(tempPath, JSON.stringify(payload), 'utf8');
    renameWithRetry(tempPath, outputPath);
    return;
  }

  const fd = fs.openSync(tempPath, 'w');
  const sources = (payload as { sources?: unknown[] }).sources;
  const streamSources = Array.isArray(sources);

  fs.writeSync(fd, '{\n');
  let firstKey = true;
  for (const [k, v] of Object.entries(payload)) {
    if (k === 'sources' && streamSources) continue;
    if (v === undefined) continue; // JSON.stringify drops undefined-valued keys; match that.
    if (!firstKey) fs.writeSync(fd, ',\n');
    fs.writeSync(fd, `  ${JSON.stringify(k)}: ${JSON.stringify(v, null, 2).replace(/\n/g, '\n  ')}`);
    firstKey = false;
  }

  if (streamSources) {
    if (!firstKey) fs.writeSync(fd, ',\n');
    fs.writeSync(fd, `  "sources": [\n`);
    for (let i = 0; i < sources.length; i++) {
      fs.writeSync(fd, `    ${JSON.stringify(sources[i])}${i < sources.length - 1 ? ',' : ''}\n`);
    }
    fs.writeSync(fd, `  ]\n`);
  }

  fs.writeSync(fd, '}\n');
  fs.closeSync(fd);
  renameWithRetry(tempPath, outputPath);
}

// Retention thresholds for JSON snapshot caches (backtest_history.json).
// High-frequency intraday depth lives in binary TS (*.bin) only.
// Tiered retention prevents V8 heap exhaustion and Anti-OOM failures in containers.
const JSON_CACHE_RETENTION_MS = {
  '1m': 3 * 24 * 60 * 60 * 1000,
  '3m': 7 * 24 * 60 * 60 * 1000,
  '5m': 14 * 24 * 60 * 60 * 1000,
  '15m': 30 * 24 * 60 * 60 * 1000,
  '30m': 30 * 24 * 60 * 60 * 1000,
  '1h': 90 * 24 * 60 * 60 * 1000,
  '2h': 90 * 24 * 60 * 60 * 1000,
  '4h': 90 * 24 * 60 * 60 * 1000,
  '6h': 90 * 24 * 60 * 60 * 1000,
  '8h': 90 * 24 * 60 * 60 * 1000,
  '12h': 90 * 24 * 60 * 60 * 1000,
  '1d': 730 * 24 * 60 * 60 * 1000, // 2 years (~500 trading days) for JSON cache; binary TS keeps all history
};

function capSnapshotForJson(
  snapshot: MarketSnapshot | null | undefined,
  { now = Date.now(), retentionRules = JSON_CACHE_RETENTION_MS }: { now?: number; retentionRules?: Record<string, number> } = {},
) {
  if (!snapshot || !Array.isArray(snapshot.sources)) return snapshot;
  let dropped = 0;
  const capped: MarketRecord[] = [];
  for (const r of snapshot.sources) {
    const retentionMs = r.timeframe ? retentionRules[r.timeframe] : undefined;
    if (retentionMs !== undefined && r.timestamp) {
      const ts = new Date(r.timestamp).getTime();
      if (!Number.isNaN(ts) && (now - ts) > retentionMs) {
        dropped++;
        continue;
      }
    }
    capped.push(r);
  }
  if (dropped === 0) return snapshot;
  return { ...snapshot, sources: capped };
}

/**
 * Splits a snapshot into families and writes them to partitioned directories.
 * outputPath should be the root cache directory.
 */
function writePartitionedSnapshot(
  rootPath: string,
  snapshot: MarketSnapshot | null | undefined,
  options: { skipCap?: boolean; now?: number; retentionRules?: Record<string, number> } = {},
): void {
  if (!snapshot || !Array.isArray(snapshot.sources)) return;

  const byFamily = new Map<string, MarketRecord[]>();
  snapshot.sources.forEach(s => {
    const family = s.family || 'unknown';
    let list = byFamily.get(family);
    if (!list) {
      list = [];
      byFamily.set(family, list);
    }
    list.push(s);
  });

  for (const [family, sources] of byFamily.entries()) {
    const familyDir = path.join(rootPath, family);
    const familyPath = path.join(familyDir, 'backtest_history.json');

    // For each family, we should ideally merge with existing if any,
    // but the caller might have already merged.
    // If rootPath/family/backtest_history.json exists, and we are not doing a full rewrite,
    // we should merge.

    const familySnapshot = {
      ...snapshot,
      sources,
      // Filter errors and windows relevant to this family if possible,
      // otherwise just replicate them.
      errors: (snapshot.errors || []).filter(e => !e.family || e.family === family),
      backfill_windows: (snapshot.backfill_windows || []).filter(w => !w.family || w.family === family)
    };

    const cappedSnapshot = options.skipCap ? familySnapshot : capSnapshotForJson(familySnapshot, options);
    writeJson(familyPath, cappedSnapshot);
  }
}

export const deriveMultiGrainInMemory = require('../../../data/storage/multi_grain_rollup.ts').deriveMultiGrainInMemory;
export const MultiGrainRollupPipeline = require('../../../data/storage/multi_grain_rollup.ts').MultiGrainRollupPipeline;
export const writeMultiGrainTsIndex = require('../../../data/storage/multi_grain_rollup.ts').writeMultiGrainTsIndex;
export { JSON_CACHE_RETENTION_MS, capSnapshotForJson, OHLCV_FAMILIES, TsIndexIntegrityError, TsIndexRetryError, isFiniteNumber, isValidTimestamp, familyFreshnessThresholdMs, mergeSnapshots, readLatestTsRecord, readSnapshot, readTsIndex, readTsIndexSince, recordKey, renameWithRetry, tsWriteLockPath, validateSnapshot, writeJson, writePartitionedSnapshot, writeTsIndex, mergeWriteBin };

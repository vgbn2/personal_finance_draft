
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const {
  familyFreshnessThresholdMs,
  readLatestTsRecord,
} = require('../../../research/contracts/analysis/validation.ts') as {
  familyFreshnessThresholdMs: (input: { family: string; timeframe: string }) => number;
  readLatestTsRecord: (tsDir: string, symbol: string, timeframe: string) => LatestRecordResult | null;
};
const { resolveConfiguredMarketUniverse } = require('../symbols/configured_universe.ts') as {
  resolveConfiguredMarketUniverse: (config: unknown) => {
    policy_version: string;
    counts: Record<string, unknown>;
    exclusions: unknown[];
    instruments: SnapshotInstrument[];
  };
};

interface SnapshotInstrument {
  instrument_id: string;
  symbol: string;
  display_name: string;
  family: string;
  market: string;
  base_timeframe: string;
  value_kind: string;
  currency_or_unit: string;
  configured_provider: string;
  schedule_basis: string;
}

interface LatestRecordResult {
  record?: {
    timestamp?: string;
    symbol?: string;
    family?: string;
    timeframe?: string;
    close?: unknown;
    provider?: string;
  };
  sourceMode?: string;
  recordCount?: number;
}

const FRESHNESS_STATES = Object.freeze(['fresh', 'delayed', 'stale', 'missing', 'invalid']);
const PROVIDER_STATES = Object.freeze(['reachable', 'degraded', 'unreachable', 'unknown']);
const UPDATE_STATES = Object.freeze(['idle', 'queued', 'running', 'succeeded', 'failed']);
const FUTURE_SKEW_MS = 5 * 60 * 1000;
const TIMEFRAME_MS: Readonly<Record<string, number>> = Object.freeze({
  '1m': 60 * 1000,
  '5m': 5 * 60 * 1000,
});

function contextValue(context: unknown, key: string): unknown {
  if (context instanceof Map) return context.get(key);
  if (context && typeof context === 'object') return (context as Record<string, unknown>)[key];
  return undefined;
}

function validIso(value: unknown): string | null {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
}

function safeErrorCode(value: unknown): string {
  const code = String(value == null ? '' : value).trim();
  return /^[a-z0-9][a-z0-9_.:-]{0,79}$/i.test(code) ? code : 'update_failed';
}

function safeProvider(value: unknown, fallback: string): string {
  const provider = String(value == null ? '' : value).trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_.:-]{0,63}$/.test(provider) ? provider : fallback;
}

function providerStateFor(provider: string, context: unknown): string {
  const candidate = String(contextValue(context, provider) || 'unknown').toLowerCase();
  return PROVIDER_STATES.includes(candidate) ? candidate : 'unknown';
}

function updateStateFor(instrumentId: string, context: unknown): { state: string; attemptedAt: string | null; error: string | null } {
  const raw = contextValue(context, instrumentId);
  if (raw === undefined || raw === null) {
    return { state: 'idle', attemptedAt: null, error: null };
  }
  const detail = (typeof raw === 'string' ? { state: raw } : raw) as Record<string, unknown>;
  const candidate = String(detail?.state || '').toLowerCase();
  if (!UPDATE_STATES.includes(candidate)) {
    return { state: 'failed', attemptedAt: null, error: 'invalid_update_state' };
  }
  return {
    state: candidate,
    attemptedAt: validIso(detail.last_update_attempt_at),
    error: detail.last_update_error_code != null
      ? safeErrorCode(detail.last_update_error_code)
      : detail.last_update_error != null
        ? 'update_failed'
        : null,
  };
}

function newCounter(states: readonly string[]): Record<string, number> {
  return Object.fromEntries(states.map((state) => [state, 0]));
}

function nyseApproximateState(nowMs: number): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(nowMs));
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  if (byType.weekday === 'Sat' || byType.weekday === 'Sun') return 'closed';
  const minute = Number(byType.hour) * 60 + Number(byType.minute);
  return minute >= 9 * 60 + 30 && minute < 16 * 60 ? 'open' : 'closed';
}

function marketStateAt(instrument: SnapshotInstrument, nowMs: number): string {
  if (instrument.schedule_basis === 'continuous_24_7') return 'open';
  if (instrument.schedule_basis === 'nyse_regular_weekdays_no_holiday_calendar') {
    return nyseApproximateState(nowMs);
  }
  return 'unknown';
}

function expectedNextAt(instrument: SnapshotInstrument, observedMs: number | null, marketState: string): string | null {
  const intervalMs = TIMEFRAME_MS[instrument.base_timeframe];
  if (observedMs === null || !Number.isFinite(observedMs) || intervalMs === undefined || !Number.isFinite(intervalMs)) return null;
  if (instrument.schedule_basis === 'calendar_unknown' || marketState === 'closed') return null;
  return new Date(observedMs + intervalMs).toISOString();
}

function classifyLatest(instrument: SnapshotInstrument, latest: LatestRecordResult | null, generatedAtMs: number) {
  const thresholdMs = familyFreshnessThresholdMs({
    family: instrument.family,
    timeframe: instrument.base_timeframe,
  });
  if (!latest) {
    return {
      state: 'missing',
      value: null as number | null,
      observedAt: null as string | null,
      ageMs: null as number | null,
      thresholdMs,
      provider: instrument.configured_provider,
      sourceMode: null as string | null,
      recordCount: null as number | null,
      error: null as string | null,
    };
  }

  const record = latest.record || {};
  const observedMs = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : Number.NaN;
  const identityMatches = record.symbol === instrument.symbol
    && record.family === instrument.family
    && record.timeframe === instrument.base_timeframe;
  const value = Number(record.close);
  const invalid = !identityMatches
    || !Number.isFinite(observedMs)
    || observedMs > generatedAtMs + FUTURE_SKEW_MS
    || !Number.isFinite(value)
    || value < 0
    || !Number.isFinite(thresholdMs)
    || thresholdMs <= 0;
  if (invalid) {
    return {
      state: 'invalid',
      value: null as number | null,
      observedAt: Number.isFinite(observedMs) && typeof record.timestamp === 'string' ? record.timestamp : null,
      ageMs: null as number | null,
      thresholdMs,
      provider: safeProvider(record.provider, instrument.configured_provider),
      sourceMode: latest.sourceMode || null,
      recordCount: Number.isInteger(latest.recordCount) ? (latest.recordCount as number) : null,
      error: 'invalid_latest_record',
    };
  }

  const ageMs = Math.max(0, generatedAtMs - observedMs);
  const state = ageMs <= thresholdMs / 2
    ? 'fresh'
    : ageMs <= thresholdMs
      ? 'delayed'
      : 'stale';
  return {
    state,
    value,
    observedAt: record.timestamp ?? null,
    ageMs,
    thresholdMs,
    provider: safeProvider(record.provider, instrument.configured_provider),
    sourceMode: latest.sourceMode || null,
    recordCount: Number.isInteger(latest.recordCount) ? (latest.recordCount as number) : null,
    error: null as string | null,
  };
}

function invalidLatest(instrument: SnapshotInstrument, error: unknown) {
  const e = error as { reason?: unknown } | null | undefined;
  return {
    state: 'invalid',
    value: null as number | null,
    observedAt: null as string | null,
    ageMs: null as number | null,
    thresholdMs: familyFreshnessThresholdMs({
      family: instrument.family,
      timeframe: instrument.base_timeframe,
    }),
    provider: instrument.configured_provider,
    sourceMode: null as string | null,
    recordCount: null as number | null,
    error: e && e.reason ? safeErrorCode(e.reason) : 'latest_read_failed',
  };
}

interface SnapshotOptions {
  clockMs?: () => number;
  nowMs?: number;
  latestReader?: (tsDir: string, symbol: string, timeframe: string) => LatestRecordResult | null;
  tsDir?: string;
  providerStates?: unknown;
  updateStates?: unknown;
  storageMode?: string;
}

function buildMarketMonitorSnapshot(config: unknown, options: SnapshotOptions = {}) {
  const clockMs = typeof options.clockMs === 'function' ? options.clockMs : Date.now;
  const startedAtMs = clockMs();
  const generatedAtMs = Number.isFinite(options.nowMs) ? (options.nowMs as number) : startedAtMs;
  if (!Number.isFinite(generatedAtMs)) throw new TypeError('market monitor snapshot requires a finite generation time');
  const universe = resolveConfiguredMarketUniverse(config);
  const latestReader = options.latestReader || readLatestTsRecord;
  const tsDir = options.tsDir;
  if (typeof tsDir !== 'string' || tsDir.length === 0) {
    throw new TypeError('market monitor snapshot requires a tsDir');
  }

  const freshness = newCounter(FRESHNESS_STATES);
  const providers = newCounter(PROVIDER_STATES);
  const updates = newCounter(UPDATE_STATES);
  const rows = universe.instruments.map((instrument) => {
    let latest;
    try {
      latest = classifyLatest(
        instrument,
        latestReader(tsDir, instrument.symbol, instrument.base_timeframe),
        generatedAtMs,
      );
    } catch (error) {
      latest = invalidLatest(instrument, error);
    }
    const providerState = providerStateFor(latest.provider, options.providerStates);
    const update = updateStateFor(instrument.instrument_id, options.updateStates);
    const marketState = marketStateAt(instrument, generatedAtMs);
    freshness[latest.state] = (freshness[latest.state] ?? 0) + 1;
    providers[providerState] = (providers[providerState] ?? 0) + 1;
    updates[update.state] = (updates[update.state] ?? 0) + 1;
    return {
      instrument_id: instrument.instrument_id,
      symbol: instrument.symbol,
      display_name: instrument.display_name,
      family: instrument.family,
      market: instrument.market,
      base_timeframe: instrument.base_timeframe,
      value: latest.value,
      value_kind: instrument.value_kind,
      currency_or_unit: instrument.currency_or_unit,
      provider: latest.provider,
      observed_at: latest.observedAt,
      age_ms: latest.ageMs,
      freshness_threshold_ms: latest.thresholdMs,
      expected_next_at: expectedNextAt(
        instrument,
        latest.observedAt === null ? null : Date.parse(latest.observedAt),
        marketState,
      ),
      freshness_state: latest.state,
      provider_state: providerState,
      update_state: update.state,
      last_update_attempt_at: update.attemptedAt,
      last_update_error: update.error || latest.error,
      record_count: latest.recordCount,
      source_mode: latest.sourceMode,
      market_state: marketState,
      schedule_basis: instrument.schedule_basis,
    };
  });

  const priceBearingTotal = rows.length;
  const reconciled = FRESHNESS_STATES.reduce((sum, state) => sum + (freshness[state] ?? 0), 0);
  if (reconciled !== priceBearingTotal) {
    throw new Error('market monitor freshness counters do not reconcile');
  }
  const durationMs = Math.max(0, clockMs() - startedAtMs);
  const storageMode = options.storageMode === 'segments'
    || (options.storageMode === undefined && process.env.SOVEREIGN_TS_STORAGE === 'segments')
    ? 'segments'
    : 'canonical';

  return {
    schema_version: 1,
    policy_version: 'global-market-monitor-v1',
    universe_policy_version: universe.policy_version,
    generated_at: new Date(generatedAtMs).toISOString(),
    snapshot_duration_ms: durationMs,
    storage_mode: storageMode,
    counts: {
      ...universe.counts,
      freshness,
      provider: providers,
      update: updates,
    },
    rows,
    exclusions: universe.exclusions,
  };
}

export { FRESHNESS_STATES, PROVIDER_STATES, UPDATE_STATES, buildMarketMonitorSnapshot, classifyLatest, marketStateAt };

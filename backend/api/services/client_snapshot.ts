'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const {
  DEFAULT_QUALITY_REPORT,
  DEFAULT_SNAPSHOT,
  REPO_ROOT,
  STORAGE_DATA_DIR,
  STORAGE_TS_DIR,
} = require('../../services/runtime/paths.ts') as {
  DEFAULT_QUALITY_REPORT: string;
  DEFAULT_SNAPSHOT: string;
  REPO_ROOT: string;
  STORAGE_DATA_DIR: string;
  STORAGE_TS_DIR: string;
};
const {
  familyFreshnessThresholdMs,
} = require('../../research/contracts/analysis/validation.ts') as {
  familyFreshnessThresholdMs: (record: Record<string, unknown>) => number;
};
const { errorCode } = require('../../services/runtime/service_heartbeat.ts') as {
  errorCode: (value: unknown) => string | null;
};
const {
  computeCachedBias,
} = require('../../../frontend/cli/commands/research/bias.ts') as {
  computeCachedBias: (symbol: string, options: Record<string, unknown>) => Promise<Record<string, unknown>>;
};
const {
  resolveRuntimePolicy,
} = require('../../services/runtime/runtime_policy.ts') as {
  resolveRuntimePolicy: (options?: Record<string, unknown>) => unknown;
};

interface JsonSnapshot {
  available: boolean;
  value: Record<string, unknown> | null;
  modified_at: string | null;
  error: string | null;
}

interface ClientPaths {
  snapshot: string;
  quality: string;
  poller: string;
  runStatus: string;
  botState: string;
}

interface ClientStatusOptions {
  now?: number;
  paths?: Partial<ClientPaths>;
  readJsonSnapshot?: (filePath: string) => JsonSnapshot;
  resolveRuntimePolicy?: (options?: Record<string, unknown>) => unknown;
  familyFreshnessThresholdMs?: (record: Record<string, unknown>) => number;
}

interface CachedBiasOptions {
  now?: number;
  tsDir?: string;
  computeCachedBias?: (symbol: string, options: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

const CACHE_DIR = path.join(STORAGE_DATA_DIR, 'cache');
const DEFAULT_CLIENT_PATHS: Readonly<ClientPaths> = Object.freeze({
  snapshot: DEFAULT_SNAPSHOT,
  quality: DEFAULT_QUALITY_REPORT,
  poller: path.join(CACHE_DIR, 'backfill_daemon_status.json'),
  runStatus: path.join(STORAGE_DATA_DIR, 'run_status.json'),
  botState: path.join(CACHE_DIR, 'bot_state.json'),
});
const SYMBOL_PATTERN = /^[A-Z0-9._:-]{1,32}$/;
const RUNNING_POLLER_STALE_MS = 10 * 60 * 1000;
const SLEEPING_POLLER_GRACE_MS = 2 * 60 * 1000;

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const timestamp = Date.parse(String(value));
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function ageMs(value: unknown, now: number): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const timestamp = Date.parse(String(value));
  return Number.isFinite(timestamp) ? Math.max(0, now - timestamp) : null;
}

function sourcePath(filePath: string): string {
  return path.relative(REPO_ROOT, filePath).split(path.sep).join('/');
}

function readJsonSnapshot(filePath: string): JsonSnapshot {
  try {
    const stat = fs.statSync(filePath);
    const value = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown> | null;
    return {
      available: true,
      value,
      modified_at: stat.mtime.toISOString(),
      error: null,
    };
  } catch (error: unknown) {
    const errCode = error && typeof error === 'object' && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
    return {
      available: false,
      value: null,
      modified_at: null,
      error: errCode === 'ENOENT' ? 'not_found' : 'unreadable',
    };
  }
}

function summarizeData(
  snapshotFile: JsonSnapshot,
  qualityFile: JsonSnapshot,
  now: number,
  freshnessThreshold: (record: Record<string, unknown>) => number,
): Record<string, unknown> {
  const snapshot = snapshotFile.value;
  const records = Array.isArray(snapshot?.sources) ? (snapshot.sources as Record<string, unknown>[]) : [];
  let latestRecordAt: string | null = null;
  let freshnessKnown = 0;
  let staleRecords = 0;

  for (const record of records) {
    const timestamp = isoOrNull(record?.timestamp || record?.time || record?.date);
    if (timestamp && (!latestRecordAt || timestamp > latestRecordAt)) {
      latestRecordAt = timestamp;
    }
    const threshold = freshnessThreshold(record || {});
    const recordAge = timestamp ? ageMs(timestamp, now) : null;
    if (Number.isFinite(threshold) && recordAge !== null && Number.isFinite(recordAge)) {
      freshnessKnown += 1;
      if (recordAge > threshold) staleRecords += 1;
    }
  }

  const available = Boolean(snapshotFile.available && snapshot && typeof snapshot === 'object');
  const stale = !available
    ? null
    : (!latestRecordAt || (freshnessKnown > 0 ? staleRecords > 0 : null));
  const quality = qualityFile.available ? qualityFile.value : null;

  return {
    available,
    mode: snapshot?.mode || null,
    fetched_at: isoOrNull(snapshot?.fetched_at),
    fetched_age_ms: ageMs(snapshot?.fetched_at, now),
    latest_record_at: latestRecordAt,
    latest_record_age_ms: ageMs(latestRecordAt, now),
    records: records.length,
    usable_records: typeof quality?.usable_records === 'number' && Number.isFinite(quality.usable_records) ? quality.usable_records : null,
    rejected_records: typeof quality?.rejected_records === 'number' && Number.isFinite(quality.rejected_records) ? quality.rejected_records : null,
    provider_errors: Array.isArray(quality?.provider_errors)
      ? quality.provider_errors.length
      : (Array.isArray(snapshot?.errors) ? snapshot.errors.length : null),
    freshness_known_records: freshnessKnown,
    stale_records: freshnessKnown > 0 ? staleRecords : null,
    stale,
    provenance: {
      snapshot: sourcePath(DEFAULT_CLIENT_PATHS.snapshot),
      quality: qualityFile.available ? sourcePath(DEFAULT_CLIENT_PATHS.quality) : null,
      cache_only: true,
    },
  };
}

function summarizePoller(
  pollerFile: JsonSnapshot,
  runStatusFile: JsonSnapshot,
  now: number,
): Record<string, unknown> {
  const report = pollerFile.value;
  const status = typeof report?.status === 'string' ? report.status : null;
  const updatedAt = isoOrNull(report?.updated_at);
  const updatedAgeMs = ageMs(updatedAt, now);
  const nextRunAt = isoOrNull(report?.next_run_at);
  const nextRunAgeMs = ageMs(nextRunAt, now);
  const active = status === 'running' || status === 'sleeping';
  let stale: boolean | null = null;
  if (status === 'running') stale = updatedAgeMs === null || !Number.isFinite(updatedAgeMs) || updatedAgeMs > RUNNING_POLLER_STALE_MS;
  if (status === 'sleeping') stale = nextRunAgeMs !== null && Number.isFinite(nextRunAgeMs) && nextRunAgeMs > SLEEPING_POLLER_GRACE_MS;
  if (status === 'idle' || status === 'stopped') stale = false;

  const loops = runStatusFile.available && runStatusFile.value && typeof runStatusFile.value === 'object'
    ? runStatusFile.value
    : null;
  const loopsAvailable = Boolean(loops && Object.keys(loops).length > 0);
  const rawOutcome = report?.last_outcome as Record<string, unknown> | undefined;
  const lastOutcome = rawOutcome && typeof rawOutcome === 'object'
    ? {
        ok: rawOutcome.ok === true,
        symbol: typeof rawOutcome.symbol === 'string' ? rawOutcome.symbol.slice(0, 32) : null,
        family: typeof rawOutcome.family === 'string' ? rawOutcome.family.slice(0, 32) : null,
        action: typeof rawOutcome.action === 'string' ? rawOutcome.action.slice(0, 48) : null,
        error_code: rawOutcome.error_code
          ? errorCode(rawOutcome.error_code)
          : (rawOutcome.error ? errorCode(rawOutcome.error) : null),
      }
    : null;

  return {
    available: pollerFile.available || loopsAvailable,
    active,
    status,
    stale,
    pid: Number.isInteger(report?.pid) ? report?.pid : null,
    cycle: typeof report?.cycle === 'number' && Number.isFinite(report.cycle) ? report.cycle : null,
    families: Array.isArray(report?.families) ? report.families : [],
    once: typeof report?.once === 'boolean' ? report.once : null,
    last_outcome: lastOutcome,
    updated_at: updatedAt,
    updated_age_ms: updatedAgeMs,
    next_run_at: nextRunAt,
    loops,
    process_verified: false,
    provenance: {
      poller: pollerFile.available ? sourcePath(DEFAULT_CLIENT_PATHS.poller) : null,
      run_status: runStatusFile.available ? sourcePath(DEFAULT_CLIENT_PATHS.runStatus) : null,
      cache_only: true,
    },
  };
}

function summarizeBot(botFile: JsonSnapshot, now: number): Record<string, unknown> {
  const state = botFile.value;
  const config = state?.config && typeof state.config === 'object' ? (state.config as Record<string, unknown>) : null;
  const history = Array.isArray(state?.cycleHistory) ? (state.cycleHistory as Record<string, unknown>[]) : [];
  const latestCycle = history[0] || null;
  const lastCycleAt = isoOrNull(state?.lastCycleAt || latestCycle?.completedAt);
  const lastCycleAgeMs = ageMs(lastCycleAt, now);
  const enabled = typeof config?.enabled === 'boolean' ? config.enabled : null;
  const intervalMs = typeof config?.intervalMinutes === 'number' && Number.isFinite(config.intervalMinutes)
    ? config.intervalMinutes * 60 * 1000
    : null;
  const stale = enabled === true
    ? (lastCycleAgeMs === null || !Number.isFinite(lastCycleAgeMs)
      || (intervalMs !== null && Number.isFinite(intervalMs) && lastCycleAgeMs > intervalMs * 2))
    : (enabled === false ? false : null);

  return {
    available: Boolean(botFile.available && state && typeof state === 'object'),
    enabled,
    live_trading_configured: typeof config?.liveTrading === 'boolean' ? config.liveTrading : null,
    positions: Array.isArray(state?.positions) ? state.positions.length : null,
    max_positions: typeof config?.maxPositions === 'number' && Number.isFinite(config.maxPositions) ? config.maxPositions : null,
    interval_minutes: typeof config?.intervalMinutes === 'number' && Number.isFinite(config.intervalMinutes) ? config.intervalMinutes : null,
    last_cycle_at: lastCycleAt,
    last_cycle_age_ms: lastCycleAgeMs,
    last_cycle: latestCycle ? {
      completed_at: isoOrNull(latestCycle.completedAt),
      dry_run: typeof latestCycle.dryRun === 'boolean' ? latestCycle.dryRun : null,
      sells_executed: typeof latestCycle.sellsExecuted === 'number' && Number.isFinite(latestCycle.sellsExecuted) ? latestCycle.sellsExecuted : null,
      buys_filled: typeof latestCycle.buysFilled === 'number' && Number.isFinite(latestCycle.buysFilled) ? latestCycle.buysFilled : null,
      errors: Array.isArray(latestCycle.errors) ? latestCycle.errors.length : null,
    } : null,
    locked_at: isoOrNull(state?.lockedAt),
    stale,
    observation_only: true,
    provenance: {
      state: botFile.available ? sourcePath(DEFAULT_CLIENT_PATHS.botState) : null,
      cache_only: true,
    },
  };
}

function buildClientStatus(
  _query: Record<string, unknown> = {},
  options: ClientStatusOptions = {},
): Record<string, unknown> {
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const paths: ClientPaths = { ...DEFAULT_CLIENT_PATHS, ...(options.paths || {}) };
  const readSnapshot = options.readJsonSnapshot || readJsonSnapshot;
  const resolvePolicy = options.resolveRuntimePolicy || resolveRuntimePolicy;
  const freshnessThreshold = options.familyFreshnessThresholdMs || familyFreshnessThresholdMs;
  const snapshotFile = readSnapshot(paths.snapshot);
  const qualityFile = readSnapshot(paths.quality);
  const pollerFile = readSnapshot(paths.poller);
  const runStatusFile = readSnapshot(paths.runStatus);
  const botFile = readSnapshot(paths.botState);
  const data = summarizeData(snapshotFile, qualityFile, now, freshnessThreshold);
  const poller = summarizePoller(pollerFile, runStatusFile, now);
  const bot = summarizeBot(botFile, now);

  let runtimePolicy: unknown = null;
  let runtimePolicyAvailable = true;
  try {
    runtimePolicy = resolvePolicy({ now: new Date(now).toISOString() });
  } catch {
    runtimePolicyAvailable = false;
  }

  return {
    ok: true,
    type: 'client_status',
    schema_version: 1,
    generated_at: new Date(now).toISOString(),
    mode: 'cached_only',
    health: {
      service: 'sovereign-web',
      available: true,
      degraded: data.available !== true
        || data.stale === true
        || poller.available !== true
        || runtimePolicyAvailable !== true,
    },
    runtime_policy: {
      available: runtimePolicyAvailable,
      value: runtimePolicy,
    },
    data,
    poller,
    bot,
  };
}

async function buildCachedBias(
  query: Record<string, unknown> = {},
  options: CachedBiasOptions = {},
): Promise<Record<string, unknown>> {
  const symbol = String(query.symbol || 'BTCUSDT').trim().toUpperCase();
  if (!SYMBOL_PATTERN.test(symbol)) {
    return {
      ok: false,
      type: 'cached_bias',
      error_code: 'invalid_symbol',
      error: 'symbol must contain 1-32 letters, numbers, dots, underscores, colons, or hyphens',
    };
  }

  const now = typeof options.now === 'number' ? options.now : Date.now();
  const tsDir = options.tsDir || STORAGE_TS_DIR;
  const compute = options.computeCachedBias || computeCachedBias;
  let result: Record<string, unknown>;
  try {
    result = await compute(symbol, {
      now,
      tsDir,
      includeMl: false,
    });
  } catch {
    return {
      ok: false,
      type: 'cached_bias',
      schema_version: 1,
      symbol,
      error_code: 'cached_bias_unavailable',
      error: 'cached bias could not be computed from local cache',
    };
  }
  const timeframes = Array.isArray(result?.timeframes) ? (result.timeframes as Record<string, unknown>[]) : [];
  const available = timeframes.some((entry) => !entry.error);

  return {
    ok: true,
    type: 'cached_bias',
    schema_version: 1,
    ...result,
    symbol,
    generated_at: result?.generated_at || new Date(now).toISOString(),
    timestamp: result?.data_as_of || null,
    available,
    stale: typeof result?.stale === 'boolean' ? result.stale : !available,
    timeframes,
    provenance: {
      ...((result?.provenance && typeof result.provenance === 'object' ? result.provenance : {}) as Record<string, unknown>),
      cache_only: true,
      auto_backfill: false,
      provider_fetch: false,
    },
  };
}

export {
  DEFAULT_CLIENT_PATHS,
  buildCachedBias,
  buildClientStatus,
  readJsonSnapshot,
  summarizeBot,
  summarizeData,
  summarizePoller,
};

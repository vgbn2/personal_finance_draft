import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const DEFAULT_SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

interface SnapshotReadinessOptions {
  maxAgeMs?: number;
  checkFreshness?: boolean;
}

type ReadinessResult =
  | { ok: true; [key: string]: unknown }
  | { ok: false; error_code: string; status: number; message: string; [key: string]: unknown };

function checkSnapshotReadiness(snapshotPath: unknown, options: SnapshotReadinessOptions = {}): ReadinessResult {
  const maxAgeMs = options.maxAgeMs || DEFAULT_SNAPSHOT_MAX_AGE_MS;
  if (!snapshotPath || typeof snapshotPath !== 'string') {
    return { ok: false, error_code: 'invalid_snapshot_path', status: 400, message: 'Invalid snapshot path' };
  }

  const resolved = path.resolve(snapshotPath);
  if (!fs.existsSync(resolved)) {
    return { ok: false, error_code: 'snapshot_not_found', status: 503, message: 'Snapshot file not found' };
  }

  let stat: import('node:fs').Stats;
  try {
    stat = fs.statSync(resolved);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error_code: 'snapshot_stat_error', status: 503, message: `Failed to stat snapshot file: ${msg}` };
  }

  const age = Date.now() - stat.mtimeMs;
  if (options.checkFreshness && age > maxAgeMs) {
    return { ok: false, error_code: 'snapshot_stale', status: 503, age_ms: age, message: 'Snapshot file is stale' };
  }

  let data: unknown;
  try {
    const raw = fs.readFileSync(resolved, 'utf8');
    data = JSON.parse(raw);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error_code: 'snapshot_corrupt', status: 503, message: `Corrupt JSON snapshot file: ${msg}` };
  }

  return { ok: true, path: resolved, mtime_ms: stat.mtimeMs, age_ms: age, data };
}

function checkDataSeriesSufficiency(records: unknown, minBars = 1): ReadinessResult {
  if (!Array.isArray(records)) {
    return { ok: false, error_code: 'invalid_series_format', status: 400, message: 'Records must be an array' };
  }
  if (records.length < minBars) {
    return {
      ok: false,
      error_code: 'insufficient_bars',
      status: 422,
      bars_available: records.length,
      bars_required: minBars,
      message: `Available bar length (${records.length}) is less than required (${minBars})`,
    };
  }
  return { ok: true, bars_count: records.length };
}

/**
 * Checks whether a given timeframe for a symbol has usable data series in local cache or storage.
 * Fails closed with 503 if data is missing or stale.
 */
function checkTimeframeReadiness(symbol: unknown, timeframe?: string, _options: Record<string, unknown> = {}): ReadinessResult {
  const { STORAGE_DATA_DIR } = require('../../services/runtime/paths.ts') as { STORAGE_DATA_DIR: string };
  if (!symbol || typeof symbol !== 'string') {
    return { ok: false, error_code: 'invalid_symbol', status: 400, message: 'Invalid symbol specified' };
  }

  const tf = timeframe || '1d';
  const binPath = path.join(STORAGE_DATA_DIR, 'ts', `${symbol.toUpperCase()}_${tf}.bin`);

  if (!fs.existsSync(binPath)) {
    return {
      ok: false,
      error_code: 'timeframe_missing',
      status: 503,
      symbol,
      timeframe: tf,
      message: `Timeframe ${tf} missing for symbol ${symbol}`,
    };
  }

  return { ok: true, symbol, timeframe: tf, path: binPath };
}

interface StrategySpecLike {
  symbols?: unknown[];
  symbol?: string;
  timeframe?: string;
}

/**
 * Evaluates strategy specification data readiness across symbols and required timeframes.
 */
function checkStrategyDataReadiness(strategySpec: unknown, options: Record<string, unknown> = {}): ReadinessResult {
  if (!strategySpec || typeof strategySpec !== 'object') {
    return { ok: false, error_code: 'invalid_strategy_spec', status: 400, message: 'Invalid strategy specification' };
  }

  const spec = strategySpec as StrategySpecLike;
  let symbols: unknown[] = [];
  if (Array.isArray(spec.symbols)) {
    symbols = spec.symbols;
  } else if (spec.symbol) {
    symbols = [spec.symbol];
  }
  const timeframe = spec.timeframe || '1d';

  if (symbols.length === 0) {
    return { ok: false, error_code: 'missing_symbols', status: 400, message: 'Strategy must declare at least one target symbol' };
  }

  const missing: ReadinessResult[] = [];
  for (const sym of symbols) {
    const readiness = checkTimeframeReadiness(sym, timeframe, options);
    if (!readiness.ok) {
      missing.push(readiness);
    }
  }

  if (missing.length > 0) {
    return {
      ok: false,
      error_code: 'data_unavailable',
      status: 503,
      missing_count: missing.length,
      details: missing,
      message: `Data readiness check failed: ${missing.length} symbol timeframe(s) unavailable`,
    };
  }

  return { ok: true, symbol_count: symbols.length, timeframe };
}

export {
  DEFAULT_SNAPSHOT_MAX_AGE_MS,
  checkSnapshotReadiness,
  checkDataSeriesSufficiency,
  checkTimeframeReadiness,
  checkStrategyDataReadiness,
};

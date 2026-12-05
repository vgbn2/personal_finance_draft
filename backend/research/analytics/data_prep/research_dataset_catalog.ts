
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');

const { loadMarketConfig } = require('../../../services/runtime/config_loader.ts') as {
  loadMarketConfig: (path: string) => Promise<MarketConfig>;
};
const { REPO_ROOT, STORAGE_TS_DIR } = require('../../../services/runtime/paths.ts') as {
  REPO_ROOT: string;
  STORAGE_TS_DIR: string;
};
const { resolveConfiguredMarketUniverse } = require('../../../data/ingestion/symbols/configured_universe.ts') as {
  resolveConfiguredMarketUniverse: (config: MarketConfig) => { instruments: UniverseInstrument[] };
};
const { assessGrainIntegrity, isFresh, readCoverage } = require('../../../data/storage/coverage.ts') as {
  assessGrainIntegrity: (tsDir: string, symbol: string, timeframe: string, family: string, coverage: CoverageRecord) => { blocking: boolean; status?: string; reason?: string };
  isFresh: (tsDir: string, symbol: string, timeframe: string, family: string, now: number) => { fresh: boolean; reason: string; ageMs: number; thresholdMs: number };
  readCoverage: (tsDir: string, symbol: string, timeframe: string, now: number) => CoverageRecord;
};
const { readManifest } = require('../../../data/storage/append_only_segments.ts') as {
  readManifest: (tsDir: string, symbol: string, timeframe: string) => { segments: unknown[] } | null;
};
const { tsIndexPath } = require('../../../data/storage/ts_index_storage.ts') as {
  tsIndexPath: (tsDir: string, symbol: string, timeframe: string) => { bin: string };
};
const { DATASET_CATALOG_VERSION } = require('../../contracts/sweep_contracts.ts') as {
  DATASET_CATALOG_VERSION: string | number;
};

interface MarketConfig {
  quality?: Record<string, unknown>;
  [family: string]: { timeframes?: string[] } | Record<string, unknown> | undefined;
}

interface UniverseInstrument {
  instrument_id: string;
  family: string;
  symbol: string;
  configured_provider?: string;
  schedule_basis?: string;
  currency_or_unit?: string;
}

interface CoverageRecord {
  exists: boolean;
  count: number;
  provider?: string;
  firstBarMs?: number | null;
  lastBarMs?: number | null;
  derivedFrom?: string | null;
}

const DEFAULT_MARKET_CONFIG = `${REPO_ROOT}/configs/markets/data_sources.yaml`;
const MAX_FINGERPRINT_BYTES = 256 * 1024 * 1024;

function parseCsvSet(value: unknown): Set<string> | null {
  if (value == null || value === '' || value === 'all') return null;
  return new Set(String(value).split(',').map((item) => item.trim()).filter(Boolean));
}

function closeFileBestEffort(fd: number | undefined): void {
  if (fd === undefined) return;
  try { fs.closeSync(fd); } catch { /* best effort */ }
}

function hashRegularFile(filePath: string, maxBytes = MAX_FINGERPRINT_BYTES):
  | { ok: true; sha512: string; bytes: number }
  | { ok: false; reason: string } {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { ok: false, reason: 'dataset_not_regular_file' };
    if (stat.size <= 0) return { ok: false, reason: 'dataset_empty_file' };
    if (stat.size > maxBytes) return { ok: false, reason: 'dataset_exceeds_fingerprint_limit' };
    const hash = crypto.createHash('sha512');
    const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, stat.size));
    let position = 0;
    while (position < stat.size) {
      const requested = Math.min(chunk.length, stat.size - position);
      const bytesRead = fs.readSync(fd, chunk, 0, requested, position);
      if (bytesRead <= 0) return { ok: false, reason: 'dataset_short_read' };
      hash.update(chunk.subarray(0, bytesRead));
      position += bytesRead;
    }
    const after = fs.fstatSync(fd);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      return { ok: false, reason: 'dataset_changed_during_fingerprint' };
    }
    return { ok: true, sha512: hash.digest('hex'), bytes: stat.size };
  } catch (error) {
    const e = error as { code?: string } | null | undefined;
    return {
      ok: false,
      reason: e?.code === 'ELOOP' ? 'dataset_symlink_rejected' : 'dataset_open_failed',
    };
  } finally {
    closeFileBestEffort(fd);
  }
}

function requestedTimeframes(config: MarketConfig, family: string, requested: Set<string> | null): string[] {
  const entry = config[family] as { timeframes?: string[] } | undefined;
  const configured = Array.isArray(entry?.timeframes) ? entry.timeframes : [];
  return configured.filter((timeframe) => requested === null || requested.has(timeframe));
}

function rejection(instrument: UniverseInstrument, timeframe: string, reason: string, details: Record<string, unknown> = {}) {
  return {
    dataset_id: `${instrument.instrument_id}:${timeframe}`,
    instrument_id: instrument.instrument_id,
    family: instrument.family,
    symbol: instrument.symbol,
    timeframe,
    eligible: false,
    reason,
    ...details,
  };
}

function baseDescriptor(instrument: UniverseInstrument, timeframe: string, coverage: CoverageRecord) {
  return {
    dataset_id: `${instrument.instrument_id}:${timeframe}`,
    instrument_id: instrument.instrument_id,
    family: instrument.family,
    symbol: instrument.symbol,
    timeframe,
    provider: coverage.provider || instrument.configured_provider || null,
    schedule_basis: instrument.schedule_basis,
    currency_or_unit: instrument.currency_or_unit,
    records: coverage.count,
    first_bar_ms: coverage.firstBarMs,
    last_bar_ms: coverage.lastBarMs,
    derived_from_timeframe: coverage.derivedFrom || null,
  };
}

interface InspectOptions {
  tsDir: string;
  now: number;
  allowStale: boolean;
  allowDerived: boolean;
  minBars: number;
  maxFingerprintBytes: number;
}

function inspectDataset(config: MarketConfig, instrument: UniverseInstrument, timeframe: string, options: InspectOptions) {
  const { tsDir, now, allowStale, allowDerived, minBars, maxFingerprintBytes } = options;
  let coverage: CoverageRecord;
  try {
    coverage = readCoverage(tsDir, instrument.symbol, timeframe, now);
  } catch (error) {
    return rejection(instrument, timeframe, 'coverage_read_failed', {
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  const descriptor = baseDescriptor(instrument, timeframe, coverage);
  if (!coverage.exists) return { ...descriptor, eligible: false, reason: 'dataset_missing' };
  if (coverage.count < minBars) return { ...descriptor, eligible: false, reason: 'insufficient_records' };

  let activeManifest: { segments: unknown[] } | null;
  try {
    activeManifest = readManifest(tsDir, instrument.symbol, timeframe);
  } catch (error) {
    return {
      ...descriptor,
      eligible: false,
      reason: 'segment_manifest_invalid',
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  if (activeManifest) {
    return {
      ...descriptor,
      eligible: false,
      reason: 'active_segments_require_immutable_snapshot',
      active_segments: activeManifest.segments.length,
    };
  }

  const freshness = isFresh(tsDir, instrument.symbol, timeframe, instrument.family, now);
  if (!allowStale && !freshness.fresh) {
    return { ...descriptor, eligible: false, reason: `freshness_${freshness.reason}` };
  }

  const grain = assessGrainIntegrity(tsDir, instrument.symbol, timeframe, instrument.family, coverage);
  if (grain.blocking) {
    return { ...descriptor, eligible: false, reason: `grain_${grain.reason}`, grain };
  }
  if (!allowDerived && coverage.derivedFrom) {
    return { ...descriptor, eligible: false, reason: 'derived_dataset_not_allowed' };
  }

  const { bin } = tsIndexPath(tsDir, instrument.symbol, timeframe);
  const fingerprint = hashRegularFile(bin, maxFingerprintBytes);
  if (!fingerprint.ok) {
    return { ...descriptor, eligible: false, reason: fingerprint.reason };
  }

  return {
    ...descriptor,
    eligible: true,
    reason: null,
    physical_path: bin,
    fingerprint: fingerprint.sha512,
    bytes: fingerprint.bytes,
    freshness: {
      reason: freshness.reason,
      age_ms: freshness.ageMs,
      threshold_ms: freshness.thresholdMs,
    },
    grain: {
      status: grain.status,
      reason: grain.reason,
    },
    quality_policy: config.quality || {},
  };
}

interface CatalogOptions {
  marketConfigPath?: string;
  config?: MarketConfig;
  symbols?: string;
  timeframes?: string;
  tsDir?: string;
  now?: number;
  allowStale?: boolean;
  allowDerived?: boolean;
  minBars?: number;
  maxFingerprintBytes?: number;
  generatedAt?: string | null;
}

async function buildResearchDatasetCatalog(options: CatalogOptions = {}) {
  const marketConfigPath = options.marketConfigPath || DEFAULT_MARKET_CONFIG;
  const config = options.config || await loadMarketConfig(marketConfigPath);
  const universe = resolveConfiguredMarketUniverse(config);
  const requestedSymbols = parseCsvSet(options.symbols);
  const requestedTfs = parseCsvSet(options.timeframes);
  const selectedInstruments = universe.instruments.filter((instrument) => (
    requestedSymbols === null || requestedSymbols.has(instrument.symbol)
  ));
  const inspectOptions: InspectOptions = {
    tsDir: options.tsDir || STORAGE_TS_DIR,
    now: Number.isFinite(options.now) ? (options.now as number) : Date.now(),
    allowStale: options.allowStale === true,
    allowDerived: options.allowDerived === true,
    minBars: Number.isInteger(options.minBars) ? (options.minBars as number) : 100,
    maxFingerprintBytes: Number.isInteger(options.maxFingerprintBytes)
      ? (options.maxFingerprintBytes as number)
      : MAX_FINGERPRINT_BYTES,
  };
  const rows: Array<{ dataset_id: string; eligible: boolean } & Record<string, unknown>> = [];
  for (const instrument of selectedInstruments) {
    for (const timeframe of requestedTimeframes(config, instrument.family, requestedTfs)) {
      rows.push(inspectDataset(config, instrument, timeframe, inspectOptions));
    }
  }
  rows.sort((left, right) => left.dataset_id.localeCompare(right.dataset_id));
  const eligible = rows.filter((row) => row.eligible);
  const rejected = rows.filter((row) => !row.eligible);
  return {
    catalog_version: DATASET_CATALOG_VERSION,
    research_only: true,
    promotion_eligible: false,
    market_config_path: marketConfigPath,
    generated_at: options.generatedAt || null,
    as_of_ms: inspectOptions.now,
    datasets: eligible,
    rejected,
    counts: {
      configured_instruments: universe.instruments.length,
      selected_instruments: selectedInstruments.length,
      discovered: rows.length,
      eligible: eligible.length,
      rejected: rejected.length,
    },
  };
}

export { DEFAULT_MARKET_CONFIG, MAX_FINGERPRINT_BYTES, baseDescriptor, buildResearchDatasetCatalog, closeFileBestEffort, hashRegularFile, inspectDataset, parseCsvSet, rejection, requestedTimeframes };

import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const fs = require('node:fs') as typeof import('node:fs');
const {
  DEFAULT_SNAPSHOT,
} = require('../../services/runtime/paths.ts') as {
  DEFAULT_SNAPSHOT: string;
};
const { isPathWithinAllowedRoots } = require('./input_validator.ts') as {
  isPathWithinAllowedRoots: (candidate: string) => boolean;
};

const DEFAULT_HISTORY = DEFAULT_SNAPSHOT;

export interface MarketRecord extends Record<string, unknown> {
  symbol: string;
  timeframe: string;
  timestamp: string | null;
  close: number;
  volume: number;
}

function stringOrFallback(value: unknown, fallback: string): string;
function stringOrFallback(value: unknown, fallback: null): string | null;
function stringOrFallback(value: unknown, fallback: string | null): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function readJsonFile(filePath: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

function parseLimit(value: unknown): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function parseSymbolList(value: unknown): string[] {
  return String(value || '')
    .split(',')
    .map((symbol) => symbol.trim())
    .filter(Boolean);
}

function finiteNumber(value: unknown): number | null;
function finiteNumber(value: unknown, fallback: number): number;
function finiteNumber(value: unknown, fallback: null): number | null;
function finiteNumber(value: unknown, fallback: number | null = null): number | null {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function parseEquityCsv(equityCsv: unknown): number[] {
  return String(equityCsv || '')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isFinite(value));
}

function maxDrawdownFromEquity(values: number[]): number {
  let peak = values[0] || 0;
  let maxDrawdown = 0;
  for (const value of values) {
    peak = Math.max(peak, value);
    const drawdown = peak > 0 ? (peak - value) / peak : 0;
    maxDrawdown = Math.max(maxDrawdown, drawdown);
  }
  return maxDrawdown;
}

function localStatsFromEquityCsv(equityCsv: unknown): Record<string, unknown> {
  const values = parseEquityCsv(equityCsv);
  if (values.length < 2) {
    return {
      available: true,
      ok: false,
      type: 'backend_stats',
      engine: 'sovereign_web_api',
      schema_version: 1,
      error: 'At least two numeric equity values are required in --equity CSV',
    };
  }

  const returns = values.slice(1).map((value, index) => {
    const previous = values[index] ?? 0;
    return previous !== 0 ? (value - previous) / previous : 0;
  });
  let average = 0;
  if (returns.length > 0) {
    const sum = returns.reduce((acc, value) => acc + value, 0);
    average = sum / returns.length;
  }

  let variance = 0;
  if (returns.length > 0) {
    const sumSqDiff = returns.reduce((acc, value) => acc + ((value - average) ** 2), 0);
    variance = sumSqDiff / returns.length;
  }
  const volatility = Math.sqrt(variance);

  let cumulativeReturn = 0;
  const firstVal = values[0] ?? 0;
  const lastVal = values[values.length - 1] ?? 0;
  if (firstVal !== 0) {
    cumulativeReturn = (lastVal - firstVal) / firstVal;
  }
  return {
    ok: true,
    type: 'backend_stats',
    engine: 'sovereign_web_api',
    schema_version: 1,
    source: 'local_equity_curve',
    degraded: true,
    metric_basis: 'unannualized_local_equity_curve',
    unavailable_metrics: ['annualized_return', 'sortino', 'calmar'],
    observations: values.length,
    cumulative_return: Number(cumulativeReturn.toFixed(8)),
    annualized_return: null,
    volatility: Number(volatility.toFixed(8)),
    sharpe: volatility > 0 ? Number((average / volatility).toFixed(8)) : 0,
    sortino: null,
    max_drawdown: Number(maxDrawdownFromEquity(values).toFixed(8)),
    calmar: null,
  };
}

function normalizeRecord(record: Record<string, unknown>): MarketRecord {
  const ts = record.timestamp ?? record.time ?? record.date ?? null;
  return {
    ...record,
    symbol: stringOrFallback(record.symbol, '').toUpperCase(),
    timeframe: stringOrFallback(record.timeframe, ''),
    timestamp: typeof ts === 'string' || typeof ts === 'number' ? String(ts) : null,
    close: Number(record.close),
    volume: Number(record.volume),
  };
}

function loadHistoryRecords(inputPath: string): MarketRecord[] {
  if (inputPath && !isPathWithinAllowedRoots(inputPath)) {
    return [];
  }
  const payload = readJsonFile(inputPath);
  if (!payload) {
    return [];
  }

  const candidateArrays = [
    payload.sources,
    payload.records,
    payload.bars,
    payload.data,
  ];
  const records = candidateArrays.find((value) => Array.isArray(value));
  return Array.isArray(records) ? (records as Record<string, unknown>[]).map(normalizeRecord) : [];
}

function sortRecordsByTime(records: MarketRecord[]): MarketRecord[] {
  return [...records].sort((a, b) => {
    const left = String(a.timestamp || '');
    const right = String(b.timestamp || '');
    return left.localeCompare(right);
  });
}

function resolveHistorySlice(
  records: MarketRecord[],
  symbol: string,
  timeframe: string,
  limit: number,
): MarketRecord[] {
  const symbolKey = stringOrFallback(symbol, '').toUpperCase();
  const timeframeKey = stringOrFallback(timeframe, '1d');
  const filtered = sortRecordsByTime(
    records.filter((record) => (
      record.symbol === symbolKey
      && record.timeframe === timeframeKey
    )),
  );
  if (filtered.length > 0) {
    return limit > 0 && filtered.length > limit ? filtered.slice(-limit) : filtered;
  }
  if (timeframeKey === '1w' || timeframeKey === '1mo') {
    return deriveCompressedHistory(records, symbolKey, timeframeKey, limit);
  }
  return [];
}

function bucketKeyForTimeframe(timestamp: string | null, timeframe: string): string {
  const text = String(timestamp || '');
  const date = new Date(text);
  if (!Number.isFinite(date.getTime())) {
    return text;
  }

  if (timeframe === '1w') {
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    const day = date.getUTCDate();
    const utc = new Date(Date.UTC(year, month, day));
    const dayIndex = utc.getUTCDay();
    const offset = dayIndex === 0 ? 6 : dayIndex - 1;
    utc.setUTCDate(utc.getUTCDate() - offset);
    return utc.toISOString().slice(0, 10);
  }

  if (timeframe === '1mo') {
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    return `${date.getUTCFullYear()}-${month}`;
  }

  return text;
}

function deriveCompressedHistory(
  records: MarketRecord[],
  symbol: string,
  timeframe: string,
  limit: number,
): MarketRecord[] {
  const symbolKey = stringOrFallback(symbol, '').toUpperCase();
  const sourceRecords = sortRecordsByTime(
    records.filter((record) => record.symbol === symbolKey && record.timeframe === '1d'),
  );
  if (!sourceRecords.length) {
    return [];
  }

  const grouped = new Map<string, MarketRecord>();
  for (const record of sourceRecords) {
    const bucket = bucketKeyForTimeframe(record.timestamp, timeframe);
    grouped.set(bucket, {
      ...record,
      timeframe,
      timestamp: bucket,
    });
  }

  let derived = sortRecordsByTime([...grouped.values()]);
  if (limit > 0 && derived.length > limit) {
    derived = derived.slice(-limit);
  }
  return derived;
}

function hasUsefulCorrelationPayload(payload: Record<string, unknown> | null | undefined): boolean {
  return Boolean(payload)
    && payload?.ok !== false
    && Number(payload?.sample_size || 0) >= 2
    && Array.isArray(payload?.values)
    && (payload.values as unknown[]).length > 0;
}

function buildMarketDataSummary(query: Record<string, unknown> = {}): Record<string, unknown> {
  const input = stringOrFallback(query.input, DEFAULT_HISTORY);
  const symbol = stringOrFallback(query.symbol, 'AAPL');
  const timeframe = stringOrFallback(query.timeframe, '1d');
  const limit = parseLimit(query.max_bars);

  const records = loadHistoryRecords(input);
  const slice = resolveHistorySlice(records, symbol, timeframe, limit);
  const first = slice[0] || ({} as Partial<MarketRecord>);
  const last = slice[slice.length - 1] || ({} as Partial<MarketRecord>);
  const closes = slice.map((record) => Number(record.close)).filter((value) => Number.isFinite(value));
  const volumes = slice.map((record) => Number(record.volume)).filter((value) => Number.isFinite(value));

  let totalVolume = 0;
  if (volumes.length > 0) {
    totalVolume = volumes.reduce((sum, value) => sum + value, 0);
  }

  return {
    available: slice.length > 0,
    ok: slice.length > 0,
    type: 'data_summary',
    engine: 'sovereign_web_api',
    schema_version: 1,
    source: 'local_fixture',
    input,
    summary: {
      symbol: symbol.toUpperCase(),
      timeframe,
      bars: slice.length,
      first_timestamp: first.timestamp || null,
      last_timestamp: last.timestamp || null,
      first_close: Number.isFinite(Number(first.close)) ? Number(first.close) : null,
      last_close: Number.isFinite(Number(last.close)) ? Number(last.close) : null,
      min_close: closes.length ? Math.min(...closes) : null,
      max_close: closes.length ? Math.max(...closes) : null,
      total_volume: totalVolume,
    },
    quality: {
      rejected_records: 0,
      usable_records: slice.length,
      stale_records: 0,
      provider_errors: 0,
    },
    records: slice,
  };
}

function pearsonCorrelation(valuesA: number[], valuesB: number[]): number {
  if (!valuesA.length || valuesA.length !== valuesB.length) {
    return 0;
  }

  const meanA = valuesA.reduce((sum, value) => sum + value, 0) / valuesA.length;
  const meanB = valuesB.reduce((sum, value) => sum + value, 0) / valuesB.length;
  let numerator = 0;
  let sumSquaresA = 0;
  let sumSquaresB = 0;
  for (let index = 0; index < valuesA.length; index += 1) {
    const deltaA = (valuesA[index] ?? 0) - meanA;
    const deltaB = (valuesB[index] ?? 0) - meanB;
    numerator += deltaA * deltaB;
    sumSquaresA += deltaA * deltaA;
    sumSquaresB += deltaB * deltaB;
  }

  const denominator = Math.sqrt(sumSquaresA * sumSquaresB);
  if (!Number.isFinite(denominator) || denominator === 0) {
    return 0;
  }
  return Number((numerator / denominator).toFixed(6));
}

function buildCorrelationMatrix(query: Record<string, unknown> = {}): Record<string, unknown> {
  const input = stringOrFallback(query.input, DEFAULT_HISTORY);
  const timeframe = stringOrFallback(query.timeframe, '1d');
  const limit = parseLimit(query.max_bars);
  const requestedSymbols = parseSymbolList(query.symbols);

  const allRecords = loadHistoryRecords(input);
  const timeframeRecords = allRecords.filter((record) => record.timeframe === timeframe);
  const candidateRecords = timeframeRecords.length > 0 ? timeframeRecords : allRecords;
  const fallbackSymbols = requestedSymbols.length > 0
    ? requestedSymbols.map((symbol) => symbol.toUpperCase())
    : ['AAPL', 'MSFT', 'SPY'];
  const discoveredSymbols = candidateRecords.length > 0
    ? candidateRecords.map((record) => record.symbol).filter(Boolean)
    : fallbackSymbols;
  const requestedOrDiscovered = requestedSymbols.length > 0
    ? requestedSymbols.map((symbol) => symbol.toUpperCase())
    : discoveredSymbols;
  const symbols = [...new Set(requestedOrDiscovered)];

  const bySymbol = new Map<string, Map<string, MarketRecord>>();
  for (const symbol of symbols) {
    const slice = resolveHistorySlice(allRecords, symbol, timeframe, limit);
    if (!slice.length) {
      continue;
    }
    const byTimestamp = new Map<string, MarketRecord>(
      slice.map((record) => [String(record.timestamp || ''), record]),
    );
    bySymbol.set(symbol, byTimestamp);
  }

  const commonTimestamps = symbols.reduce((shared, symbol, index) => {
    const symMap = bySymbol.get(symbol);
    const timestamps = new Set(symMap ? [...symMap.keys()] : []);
    if (index === 0) {
      return timestamps;
    }
    return new Set([...shared].filter((timestamp) => timestamps.has(timestamp)));
  }, new Set<string>());
  const alignedTimestamps = [...commonTimestamps].sort((left, right) => left.localeCompare(right));
  const alignedValues = symbols.map((symbol) => {
    const symbolMap = bySymbol.get(symbol);
    return alignedTimestamps.map((timestamp) => Number(symbolMap?.get(timestamp)?.close));
  });
  const completeIndices = alignedTimestamps
    .map((_, index) => index)
    .filter((index) => alignedValues.every((series) => Number.isFinite(series[index])));
  const finalTimestamps = completeIndices.map((index) => alignedTimestamps[index] ?? '');
  const finalValues = alignedValues.map((series) => completeIndices.map((index) => series[index] ?? 0));
  const hasSufficientOverlap = finalTimestamps.length >= 2;
  const size = symbols.length;
  const values = Array.from({ length: size }, (_, rowIndex) => Array.from({ length: size }, (__, columnIndex) => {
    if (rowIndex === columnIndex) {
      return 1;
    }
    return pearsonCorrelation(finalValues[rowIndex] ?? [], finalValues[columnIndex] ?? []);
  }));

  return {
    available: hasSufficientOverlap,
    ok: hasSufficientOverlap,
    type: 'correlation_matrix',
    engine: 'sovereign_web_api',
    schema_version: 1,
    source: 'local_fixture',
    input,
    timeframe,
    labels: symbols,
    values,
    sample_size: finalTimestamps.length,
    error: hasSufficientOverlap ? null : 'insufficient_aligned_observations',
  };
}

function buildMarketUniverse(query: Record<string, unknown> = {}): Record<string, unknown> {
  const input = stringOrFallback(query.input, DEFAULT_HISTORY);
  const limit = parseLimit(query.max_entries);
  const records = loadHistoryRecords(input);
  const bySymbol = new Map<string, {
    symbol: string;
    records: number;
    first_timestamp: string | null;
    last_timestamp: string | null;
  }>();

  for (const record of records) {
    if (!record.symbol) {
      continue;
    }
    const current = bySymbol.get(record.symbol) || {
      symbol: record.symbol,
      records: 0,
      first_timestamp: record.timestamp || null,
      last_timestamp: record.timestamp || null,
    };
    current.records += 1;
    if (!current.first_timestamp || String(record.timestamp || '').localeCompare(String(current.first_timestamp)) < 0) {
      current.first_timestamp = record.timestamp || null;
    }
    if (!current.last_timestamp || String(record.timestamp || '').localeCompare(String(current.last_timestamp)) > 0) {
      current.last_timestamp = record.timestamp || null;
    }
    bySymbol.set(record.symbol, current);
  }

  const entries = [...bySymbol.values()]
    .sort((left, right) => right.records - left.records || left.symbol.localeCompare(right.symbol));

  return {
    available: entries.length > 0,
    ok: entries.length > 0,
    type: 'universe_summary',
    engine: 'sovereign_web_api',
    schema_version: 1,
    source: 'local_fixture',
    input,
    entries: limit > 0 ? entries.slice(0, limit) : entries,
  };
}

function buildPortfolioSnapshot(query: Record<string, unknown> = {}): Record<string, unknown> {
  const cash = Number(stringOrFallback(query.cash, '10000.0'));
  const positions = String(query.positions || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [symbol, quantity, averagePrice] = entry.split(':').map((part) => part.trim());
      return {
        symbol: stringOrFallback(symbol, '').toUpperCase(),
        quantity: Number(quantity || 0),
        average_price: Number(averagePrice || 0),
      };
    })
    .filter((position) => position.symbol);

  const market_value = positions.reduce((sum, position) => sum + (position.quantity * position.average_price), 0);
  return {
    available: true,
    ok: true,
    type: 'portfolio_snapshot',
    engine: 'sovereign_web_api',
    schema_version: 1,
    source: 'local_fixture',
    cash: Number.isFinite(cash) ? cash : 0,
    positions,
    summary: {
      market_value,
      equity: (Number.isFinite(cash) ? cash : 0) + market_value,
      positions: positions.length,
    },
  };
}

function localBackendFallback(command: string, query: Record<string, unknown> = {}): Record<string, unknown> {
  switch (command) {
    case 'data summary':
      return buildMarketDataSummary(query);
    case 'correlation':
      return buildCorrelationMatrix(query);
    case 'universe':
      return buildMarketUniverse(query);
    case 'portfolio':
      return buildPortfolioSnapshot(query);
    default:
      return {
        available: false,
        ok: false,
        error: `No local fallback available for ${command}`,
      };
  }
}

export {
  DEFAULT_HISTORY,
  stringOrFallback,
  readJsonFile,
  parseLimit,
  parseSymbolList,
  finiteNumber,
  clamp,
  parseEquityCsv,
  maxDrawdownFromEquity,
  localStatsFromEquityCsv,
  normalizeRecord,
  loadHistoryRecords,
  sortRecordsByTime,
  resolveHistorySlice,
  bucketKeyForTimeframe,
  deriveCompressedHistory,
  hasUsefulCorrelationPayload,
  buildMarketDataSummary,
  pearsonCorrelation,
  buildCorrelationMatrix,
  buildMarketUniverse,
  buildPortfolioSnapshot,
  localBackendFallback,
};

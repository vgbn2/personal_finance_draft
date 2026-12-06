import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const {
  candlesToSources,
  loadSampleSources,
  recordBackfillSummary,
  withProviderLogFilter,
} = require('../../../../../frontend/cli/commands/research/research_sources.ts');
const backendBackfill = require('../../../../../backend/data/ingestion/backfill.ts');

test('sample source generation uses canonical feature bars and source defaults', () => {
  const result = loadSampleSources([]);
  assert.equal(result.snapshot.mode, 'sample');
  assert.equal(result.snapshot.sources.length, 240);
  assert.deepEqual([...new Set(result.snapshot.sources.map((record: Record<string, any>) => record.symbol))], ['SPY', 'BTCUSDT']);
});

test('converts candles and retains full backfill window summary fields', () => {
  assert.deepEqual(candlesToSources([{ openTime: 0, open: 1, high: 2, low: 0.5, close: 1.5, volume: 3 }], 'equities', 'alpaca', 'SPY', '1d')[0], {
    family: 'equities', provider: 'alpaca', symbol: 'SPY', timeframe: '1d', timestamp: '1970-01-01T00:00:00.000Z',
    open: 1, high: 2, low: 0.5, close: 1.5, volume: 3, source: 'alpaca-1d-history',
  });
  const summaries: Array<Record<string, unknown>> = [];
  recordBackfillSummary(summaries, Object.assign([], { backfillMeta: {
    requested_window: 'a', actual_window: 'b', fetched_bars: 2, workers: 1,
    worker_windows: [{ worker: 1, requested_window: 'a', actual_window: 'b', fetched_bars: 2, chunks: [] }],
  } }), 'equities', 'alpaca', 'SPY', '1d');
  assert.equal(summaries[0]?.requested_window, 'a');
  assert.equal((summaries[0]?.worker_windows as Array<Record<string, unknown>>)[0]?.fetched_bars, 2);
});

test('provider log filter hides noise but retains failures and debug output', async () => {
  const originalLog = console.log;
  const originalWarn = console.warn;
  const logs: unknown[][] = [];
  const warnings: unknown[][] = [];
  const captureLog = (...items: unknown[]) => {
    logs.push(items);
  };
  const captureWarn = (...items: unknown[]) => {
    warnings.push(items);
  };
  console.log = captureLog;
  console.warn = captureWarn;
  try {
    await withProviderLogFilter([], async () => {
      console.log('[DEBUG] hidden');
      console.warn('[INGEST] hidden');
      console.log('visible progress');
      console.warn('[BACKFILL] visible failure');
    });
    assert.deepEqual(logs, [['visible progress']]);
    assert.deepEqual(warnings, [['[BACKFILL] visible failure']]);
    assert.equal(console.log, captureLog);
    assert.equal(console.warn, captureWarn);
    await withProviderLogFilter(['--debug'], async () => {
      assert.equal(console.log, captureLog);
      assert.equal(console.warn, captureWarn);
      console.log('[DEBUG] visible');
      console.warn('[INGEST] visible');
    });
    assert.deepEqual(logs[1], ['[DEBUG] visible']);
    assert.deepEqual(warnings[1], ['[INGEST] visible']);
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
});

test('provider log filter always restores global console methods', async () => {
  const originalLog = console.log;
  const originalWarn = console.warn;
  await assert.rejects(withProviderLogFilter([], async () => { throw new Error('controlled'); }), /controlled/);
  assert.equal(console.log, originalLog);
  assert.equal(console.warn, originalWarn);
  assert.equal(await withProviderLogFilter([], async () => 'complete'), 'complete');
  assert.equal(console.log, originalLog);
  assert.equal(console.warn, originalWarn);
});

test('CLI source-loader compatibility namespace does not expose backend-only operations', async () => {
  const loader = require('../../../../../frontend/cli/commands/research/research_sources.ts');
  assert.equal(Object.hasOwn(loader, 'loadHistoricalMarketSources'), false);
  assert.equal(Object.hasOwn(loader, 'fetchPaginated'), false);
  assert.equal(Object.hasOwn(loader, 'fetchParallelBackfill'), false);
  assert.equal(typeof backendBackfill.fetchPaginated, 'function');
  assert.equal(typeof backendBackfill.fetchParallelBackfill, 'function');
});

test('candlesToSources and recordBackfillSummary are canonical CLI research source helpers', () => {
  const loader = require('../../../../../frontend/cli/commands/research/research_sources.ts');
  assert.equal(typeof candlesToSources, 'function');
  assert.equal(typeof recordBackfillSummary, 'function');
  assert.equal(loader.candlesToSources, candlesToSources);
  assert.equal(loader.recordBackfillSummary, recordBackfillSummary);
  assert.equal(backendBackfill.candlesToSources, undefined);
  assert.equal(backendBackfill.recordBackfillSummary, undefined);
});

test('recordBackfillSummary handles null and undefined candle arrays without modifying summaries', () => {
  const summaries: Array<Record<string, unknown>> = [];
  recordBackfillSummary(
    summaries,
    null as unknown as Parameters<typeof recordBackfillSummary>[1],
    'equities',
    'alpaca',
    'SPY',
    '1d',
  );
  recordBackfillSummary(
    summaries,
    undefined as unknown as Parameters<typeof recordBackfillSummary>[1],
    'equities',
    'alpaca',
    'SPY',
    '1d',
  );
  assert.equal(summaries.length, 0);
});

test('recordBackfillSummary handles candle array without backfillMeta without modifying summaries', () => {
  const summaries: Array<Record<string, unknown>> = [];
  recordBackfillSummary(
    summaries,
    [],
    'equities',
    'alpaca',
    'SPY',
    '1d',
  );
  recordBackfillSummary(
    summaries,
    [
      {
        openTime: 0,
        open: 1,
        high: 2,
        low: 0.5,
        close: 1.5,
        volume: 3,
      },
    ],
    'equities',
    'alpaca',
    'SPY',
    '1d',
  );
  assert.equal(summaries.length, 0);
});

test('recordBackfillSummary handles empty backfillMeta object', () => {
  const summaries: Array<Record<string, unknown>> = [];
  recordBackfillSummary(
    summaries,
    Object.assign([], {
      backfillMeta: {},
    }),
    'crypto',
    'binance',
    'BTCUSDT',
    '1h',
  );
  assert.equal(summaries.length, 1);
  assert.deepEqual(
    summaries[0],
    {
      family: 'crypto',
      symbol: 'BTCUSDT',
      provider: 'binance',
      timeframe: '1h',
      requested_window: undefined,
      actual_window: undefined,
      max_bars: undefined,
      fetched_bars: 0,
      workers: null,
      chunks: null,
      worker_windows: null,
    },
  );
});

test('recordBackfillSummary handles zero values across all summary fields and missing provider', () => {
  const summaries: Array<Record<string, unknown>> = [];
  recordBackfillSummary(
    summaries,
    Object.assign([], {
      backfillMeta: {
        provider: '',
        requested_window: '',
        actual_window: '',
        provider_max_bars: 0,
        fetched_bars: 0,
        workers: 0,
        chunks: [],
        worker_windows: [
          {
            worker: 0,
            requested_window: '',
            actual_window: '',
            provider_max_bars: 0,
            fetched_bars: 0,
            chunks: [],
          },
        ],
      },
    }),
    'equities',
    'alpaca',
    'SPY',
    '1d',
  );
  assert.equal(summaries.length, 1);
  assert.deepEqual(
    summaries[0],
    {
      family: 'equities',
      symbol: 'SPY',
      provider: 'alpaca',
      timeframe: '1d',
      requested_window: '',
      actual_window: '',
      max_bars: 0,
      fetched_bars: 0,
      workers: null,
      chunks: 0,
      worker_windows: [
        {
          worker: 0,
          requested_window: '',
          actual_window: '',
          max_bars: 0,
          fetched_bars: 0,
          chunks: 0,
        },
      ],
    },
  );
});

test('candlesToSources handles empty candle array and zero-value candles', () => {
  assert.deepEqual(
    candlesToSources(
      [],
      'crypto',
      'binance',
      'ETHUSDT',
      '5m',
    ),
    [],
  );
  const zeroCandle = {
    openTime: 0,
    open: 0,
    high: 0,
    low: 0,
    close: 0,
    volume: 0,
  };
  const sources = candlesToSources(
    [zeroCandle],
    'crypto',
    'binance',
    'ETHUSDT',
    '5m',
  );
  assert.equal(sources.length, 1);
  assert.deepEqual(
    sources[0],
    {
      family: 'crypto',
      provider: 'binance',
      symbol: 'ETHUSDT',
      timeframe: '5m',
      timestamp: '1970-01-01T00:00:00.000Z',
      open: 0,
      high: 0,
      low: 0,
      close: 0,
      volume: 0,
      source: 'binance-5m-history',
    },
  );
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  deriveMultiGrainInMemory,
  MultiGrainRollupPipeline,
  sanitizeRecord,
  writeMultiGrainTsIndex,
} = require('../../../../backend/data/storage/multi_grain_rollup.ts');
const { readTsIndex, tsIndexPath } = require('../../../../backend/data/storage/ts_index_storage.ts');

function tempDir(): string {
  return fs.mkdtempSync(path.join('/tmp/opencode', 'multi-grain-'));
}

function generate1mBars(symbol: string, count = 60, startIso = '2026-06-12T14:00:00.000Z') {
  const baseMs = Date.parse(startIso);
  return Array.from({ length: count }, (_, index) => {
    const close = 100 + index;
    return {
      symbol,
      family: 'crypto',
      provider: 'binance',
      timeframe: '1m',
      timestamp: new Date(baseMs + index * 60_000).toISOString(),
      open: close,
      high: close + 0.5,
      low: close - 0.5,
      close,
      volume: 2,
    };
  });
}

test('deriveMultiGrainInMemory: deterministic OHLCV, volume conservation and source metadata', () => {
  const bars = generate1mBars('BTC');
  const { derived, sources, counts } = deriveMultiGrainInMemory(bars, {
    targetTimeframes: ['5m', '15m', '30m', '1h'],
  });
  assert.deepEqual(counts, { '5m': 12, '15m': 4, '30m': 2, '1h': 1 });
  assert.deepEqual(derived['1h']?.[0], {
    symbol: 'BTC', timeframe: '1h', family: 'crypto', provider: 'binance',
    timestamp: '2026-06-12T14:00:00.000Z', open: 100, high: 159.5, low: 99.5,
    close: 159, volume: 120, derived_from_timeframe: '1m',
  });
  for (const timeframe of ['5m', '15m', '30m', '1h']) {
    assert.equal(derived[timeframe]?.reduce((sum: number, bar: Record<string, any>) => sum + bar.volume, 0), 120);
  }
  assert.equal(sources.length, 79);
  assert.equal(sources[0]?.timestamp, bars[0]?.timestamp);
  assert.equal(sources[0]?.provider, 'binance');
  assert.equal(derived['5m']?.[1]?.timestamp, '2026-06-12T14:05:00.000Z');
  assert.equal(derived['5m']?.[1]?.close, 109);
});

test('deriveMultiGrainInMemory sorts out-of-order bars chronologically', () => {
  const bars = generate1mBars('ETH', 10);
  const forward = deriveMultiGrainInMemory(bars, { targetTimeframes: ['5m'] });
  const reverse = deriveMultiGrainInMemory([...bars].reverse(), { targetTimeframes: ['5m'] });
  assert.deepEqual(reverse.derived['5m'], forward.derived['5m']);
  assert.equal(reverse.derived['5m']?.length, 2);
});

test('deriveMultiGrainInMemory handles time gaps and missing bars cleanly', () => {
  const gaps = [
    { symbol: 'SOL', timestamp: '2026-06-12T14:00:00.000Z', open: 150, high: 151, low: 149, close: 150.5, volume: 5 },
    { symbol: 'SOL', timestamp: '2026-06-12T14:01:00.000Z', open: 150.5, high: 152, low: 150, close: 151, volume: 5 },
    { symbol: 'SOL', timestamp: '2026-06-12T14:27:00.000Z', open: 155, high: 156, low: 154, close: 155.5, volume: 10 },
  ];
  const gapBars = deriveMultiGrainInMemory(gaps, { targetTimeframes: ['5m', '15m'] }).derived;
  assert.deepEqual(gapBars['5m']?.map((bar: Record<string, any>) => [bar.timestamp, bar.volume]), [
    ['2026-06-12T14:00:00.000Z', 10], ['2026-06-12T14:25:00.000Z', 10],
  ]);
  assert.deepEqual(gapBars['15m']?.map((bar: Record<string, any>) => bar.timestamp), [
    '2026-06-12T14:00:00.000Z', '2026-06-12T14:15:00.000Z',
  ]);
});

test('deriveMultiGrainInMemory replaces same-symbol duplicate timestamps before aggregation', () => {
  const bars = [
    { symbol: 'BTC', timestamp: '2026-06-12T14:00:00.000Z', open: 100, high: 101, low: 99, close: 100, volume: 1 },
    { symbol: 'BTC', timestamp: '2026-06-12T14:00:00.000Z', open: 100, high: 102, low: 98, close: 101, volume: 2 },
    { symbol: 'BTC', timestamp: '2026-06-12T14:01:00.000Z', open: 101, high: 103, low: 100, close: 102, volume: 3 },
  ];
  const result = deriveMultiGrainInMemory(bars, { targetTimeframes: ['5m'] });
  assert.equal(result.derived['5m']?.[0]?.volume, 5);
  assert.equal(result.derived['5m']?.[0]?.high, 103);
  assert.equal(result.derived['5m']?.[0]?.low, 98);
});

test('sanitizeRecord enforces OHLC bounds and clamps invalid volume', () => {
  const normalized = sanitizeRecord({
    symbol: 'bad', timestamp: '2026-06-12T14:00:00.000Z', open: 100,
    high: 90, low: 110, close: 105, volume: -10,
  });
  assert.equal(normalized?.high, 105);
  assert.equal(normalized?.low, 100);
  assert.equal(normalized?.volume, 0);
  assert.equal(sanitizeRecord({ timestamp: 'bad', open: 1, close: 1 }), null);
});

test('MultiGrainRollupPipeline emits rollover, update and retroactive events and flushes state', () => {
  const pipeline = new MultiGrainRollupPipeline({ baseTimeframe: '1m', targetTimeframes: ['5m', '15m'] });
  const closed: Array<{ timeframe: string; bar?: { timestamp: string; open: number; close: number; volume: number } }> = [];
  pipeline.onBarClosed((event: { timeframe: string; bar?: { timestamp: string; open: number; close: number; volume: number } }) => closed.push(event));
  for (let index = 0; index < 5; index += 1) {
    pipeline.ingest({
      symbol: 'BTC', timestamp: new Date(Date.parse('2026-06-12T14:00:00.000Z') + index * 60_000).toISOString(),
      open: 100 + index, high: 101 + index, low: 99 + index, close: 100 + index, volume: 1,
    });
  }
  assert.equal(closed.length, 0);
  assert.equal(pipeline.getOpenBuckets('BTC').find((bar: Record<string, any>) => bar.timeframe === '5m')?.count, 5);
  const rollover = pipeline.ingest({
    symbol: 'BTC', timestamp: '2026-06-12T14:05:00.000Z',
    open: 105, high: 106, low: 104, close: 105, volume: 1,
  });
  assert.equal(rollover?.closed.length, 1);
  assert.deepEqual(closed[0]?.bar, {
    symbol: 'BTC', timeframe: '5m', family: 'unknown', provider: 'rollup',
    timestamp: '2026-06-12T14:00:00.000Z', open: 100, high: 105, low: 99,
    close: 104, volume: 5, derived_from_timeframe: '1m',
  });
  assert.equal(pipeline.flush().counts['5m'], 1);
  assert.ok(pipeline.ingest({
    symbol: 'BTC', timestamp: '2026-06-12T14:01:00.000Z',
    open: 101, high: 102, low: 100, close: 101, volume: 1,
  }));
  pipeline.removeSymbol('BTC');
  assert.equal(pipeline.getOpenBuckets('BTC').length, 0);
  pipeline.clear();
  assert.equal(pipeline.activeBuckets.size, 0);
});

test('writeMultiGrainTsIndex writes SOVT bins and canonical readback for base and derived bars', () => {
  const tsDir = tempDir();
  try {
    const result = writeMultiGrainTsIndex(tsDir, { sources: generate1mBars('AVAX') }, {
      targetTimeframes: ['5m', '15m', '1h', '1d'],
    });
    assert.deepEqual(result, { ok: true, total_records: 78, counts: { '5m': 12, '15m': 4, '1h': 1, '1d': 1 } });
    for (const [timeframe, count] of [['1m', 60], ['5m', 12], ['15m', 4], ['1h', 1], ['1d', 1]] as const) {
      const binPath = tsIndexPath(tsDir, 'AVAX', timeframe).bin;
      const bin = fs.readFileSync(binPath);
      assert.equal(bin.toString('ascii', 0, 4), 'SOVT');
      assert.equal(bin.readUInt32LE(4), count);
      const records = readTsIndex(tsDir, 'AVAX', timeframe);
      assert.equal(records?.length, count);
      assert.equal(records?.[0]?.family, 'crypto');
      assert.equal(records?.[0]?.provider, 'binance');
    }
    const empty = writeMultiGrainTsIndex(tsDir, { sources: [] });
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.equal(empty.error, 'empty_snapshot');
  } finally {
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('StreamingQuoteRouter enables rollups and dispatches multi-grain close events', async () => {
  const { StreamingQuoteRouter } = require('../../../../backend/data/ingestion/streaming/streaming_quote_router.ts');
  const router = new StreamingQuoteRouter({
    enableRollup: true,
    rollupOptions: { baseTimeframe: '1m', targetTimeframes: ['5m'] },
  });
  const payloads: Array<Record<string, unknown>> = [];
  router.subscribe((payload: unknown) => payloads.push(payload as Record<string, unknown>));
  const baseTime = Date.parse('2026-06-12T14:00:00.000Z');
  for (let index = 0; index < 5; index += 1) {
    router.ingestBar('ETH', {
      family: 'crypto', provider: 'binance', symbol: 'ETH', timeframe: '1m',
      timestamp: new Date(baseTime + index * 60_000).toISOString(),
      open: 3000 + index, high: 3005 + index, low: 2995 + index,
      close: 3000 + index, volume: 1,
    });
  }
  assert.deepEqual(router.getOpenBuckets('ETH').map((bar: Record<string, any>) => [bar.timeframe, bar.count, bar.volume]), [['5m', 5, 5]]);
  router.ingestBar('ETH', {
    family: 'crypto', provider: 'binance', symbol: 'ETH', timeframe: '1m',
    timestamp: '2026-06-12T14:05:00.000Z', open: 3005, high: 3010,
    low: 3000, close: 3005, volume: 1,
  });
  const close = payloads.find((payload) => payload.event === 'bar_closed' && payload.timeframe === '5m')!;
  assert.ok(close, 'router dispatched bar_closed for 5m');
  assert.equal((close.bar as Record<string, unknown>).open, 3000);
  assert.equal((close.bar as Record<string, unknown>).close, 3004);
  assert.equal((close.bar as Record<string, unknown>).volume, 5);
});

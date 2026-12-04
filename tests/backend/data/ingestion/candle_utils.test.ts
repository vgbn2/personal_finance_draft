const assert = require('node:assert/strict');
const { test } = require('node:test');
const { aggregateCandles, } = require('../../../../backend/scripts/data_ops/ingest_market_data/candle_utils.ts');
const { selectYahooBase, openSkyRegions, OPEN_SKY_REGIONS } = require('../../../../backend/scripts/data_ops/ingest_market_data/constants.ts');

type Candle = { openTime: number; open: number; high: number; low: number; close: number; volume: number };
test('source aggregation preserves OHLCV, provenance and calendar boundaries', () => {
  const candles: Candle[] = [
    { openTime: Date.parse('2026-06-01T00:00:00Z'), open: 10, high: 13, low: 8, close: 12, volume: 2 },
    { openTime: Date.parse('2026-06-07T00:00:00Z'), open: 12, high: 16, low: 11, close: 14, volume: 3 },
    { openTime: Date.parse('2026-06-08T00:00:00Z'), open: 14, high: 17, low: 12, close: 15, volume: 4 },
  ];
  const rows = aggregateCandles(candles, '1w', 'TST', 'fixture', 'equities', { sourceTimeframe: '1d' });
  assert.deepEqual(rows.map((row: Record<string, any>) => [row.timestamp, row.open, row.high, row.low, row.close, row.volume]), [
    ['2026-06-01T00:00:00.000Z', 10, 16, 8, 14, 5],
    ['2026-06-08T00:00:00.000Z', 14, 17, 12, 15, 4],
  ]);
  assert.equal(rows[0]!.provenance, 'fixture-rollup-from-1d');
  assert.equal(rows[0]!.derived_from_timeframe, '1d');
  assert.equal(rows[0]!.experimental_only, undefined);
  assert.equal(aggregateCandles(candles, '1h', 'TST', 'fixture', 'equities', { baseTimeframe: '1d' })[0]!.experimental_only, true);
  assert.throws(() => aggregateCandles(candles, 'bad', 'TST', 'fixture'), /Unsupported timeframe/);
  assert.deepEqual(selectYahooBase(['4h', '1d'], 800), { base: '1h', effectiveDays: 730 });
  assert.deepEqual(selectYahooBase(['1w'], 800), { base: '1wk', effectiveDays: 800 });
  assert.notEqual(openSkyRegions(), OPEN_SKY_REGIONS);
  assert.deepEqual(openSkyRegions(), OPEN_SKY_REGIONS);
  console.log('three daily candles -> two Monday-aligned weekly OHLCV bars; provenance and daily-derived warning retained');
});

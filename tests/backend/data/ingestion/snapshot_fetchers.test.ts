const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchCryptoSnapshot, parseStooqCsv } = require('../../../../backend/scripts/data_ops/ingest_market_data/snapshot_fetchers.ts');

test('Binance response traverses transport, provider parsing, timeframe aggregation, and snapshot routing', async () => {
  const originalFetch = globalThis.fetch;
  const requested: URL[] = [];
  globalThis.fetch = async (input) => {
    requested.push(new URL(String(input)));
    return new Response(JSON.stringify([
      [Date.UTC(2026, 0, 1), '10', '13', '9', '12', '100'],
      [Date.UTC(2026, 0, 2), '12', '14', '11', '13', '200'],
    ]), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    const records = await fetchCryptoSnapshot('binance', 'BTCUSDT', ['1d'], 'crypto', {
      historyDays: 5,
      startTime: Date.UTC(2026, 0, 1),
      endTime: Date.UTC(2026, 0, 3),
    });

    assert.equal(requested.length, 1, 'exactly one provider HTTP response is consumed');
    assert.equal(requested[0]!.hostname, 'api.binance.com');
    assert.equal(requested[0]!.searchParams.get('symbol'), 'BTCUSDT');
    assert.equal(requested[0]!.searchParams.get('interval'), '1d');
    assert.equal(records.length, 1, 'short-history contract returns latest aggregated snapshot');
    assert.deepEqual(
      { family: records[0]!.family, provider: records[0]!.provider, symbol: records[0]!.symbol, timeframe: records[0]!.timeframe, timestamp: records[0]!.timestamp, open: records[0]!.open, high: records[0]!.high, low: records[0]!.low, close: records[0]!.close, volume: records[0]!.volume },
      { family: 'crypto', provider: 'binance', symbol: 'BTCUSDT', timeframe: '1d', timestamp: '2026-01-02T00:00:00.000Z', open: 12, high: 14, low: 11, close: 13, volume: 200 },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Stooq CSV parser keeps valid rows sorted and ignores unusable values', () => {
  const records = parseStooqCsv('Date,Open,High,Low,Close,Volume\n2026-01-02,12,14,11,13,20\n2026-01-01,10,13,9,12,10\n2026-01-03,bad,14,11,13,30');
  assert.deepEqual(records.map(({ openTime, close, volume }: Record<string, any>) => ({ openTime, close, volume })), [
    { openTime: Date.UTC(2026, 0, 1), close: 12, volume: 10 },
    { openTime: Date.UTC(2026, 0, 2), close: 13, volume: 20 },
  ]);
});

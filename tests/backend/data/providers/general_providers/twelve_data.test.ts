const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchTwelveDataSnapshot, normalizeSymbol } = require('../../../../../backend/data/providers/general_providers/twelve_data.ts');

test('Twelve Data builds request and converts response rows into ordered OHLCV candles', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.TWELVE_DATA_API_KEY;
  process.env.TWELVE_DATA_API_KEY = 'fixture-key';
  const requests: URL[] = [];
  globalThis.fetch = async (input) => {
    requests.push(new URL(String(input)));
    return new Response(JSON.stringify({ status: 'ok', values: [
      { datetime: '2026-05-31 10:00:00', open: '1.5', high: '2.5', low: '1', close: '2', volume: '12' },
      { datetime: '2026-05-31 09:00:00', open: '1', high: '2', low: '0.5', close: '1.5', volume: '10' },
      { datetime: 'invalid', open: '3', high: '4', low: '2', close: '3', volume: '1' },
    ] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    assert.equal(normalizeSymbol('crypto', 'BTCUSDT'), 'BTC/USD');
    const rows = await fetchTwelveDataSnapshot('crypto', 'BTCUSDT', ['1h'], { startTime: Date.parse('2026-05-30T00:00:00Z'), endTime: Date.parse('2026-06-01T00:00:00Z') });
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.origin, 'https://api.twelvedata.com');
    assert.equal(requests[0]?.searchParams.get('symbol'), 'BTC/USD');
    assert.equal(requests[0]?.searchParams.get('interval'), '1h');
    assert.equal(requests[0]?.searchParams.get('timezone'), 'UTC');
    assert.equal(requests[0]?.searchParams.get('apikey'), 'fixture-key');
    assert.equal(requests[0]?.searchParams.get('start_date'), '2026-05-30T00:00:00.000Z');
    assert.equal(requests[0]?.searchParams.get('end_date'), '2026-06-01T00:00:00.000Z');
    assert.deepEqual(rows.map(({ timestamp, open, high, low, close, volume, provider, symbol }: Record<string, any>) => ({ timestamp, open, high, low, close, volume, provider, symbol })), [
      { timestamp: '2026-05-31T09:00:00.000Z', open: 1, high: 2, low: 0.5, close: 1.5, volume: 10, provider: 'twelve', symbol: 'BTCUSDT' },
      { timestamp: '2026-05-31T10:00:00.000Z', open: 1.5, high: 2.5, low: 1, close: 2, volume: 12, provider: 'twelve', symbol: 'BTCUSDT' },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.TWELVE_DATA_API_KEY;
    else process.env.TWELVE_DATA_API_KEY = originalKey;
  }
});

test('Twelve Data preserves API HTTP failure message', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.TWELVE_DATA_API_KEY;
  process.env.TWELVE_DATA_API_KEY = 'fixture-key';
  globalThis.fetch = async () => new Response('', { status: 503 });
  try {
    await assert.rejects(fetchTwelveDataSnapshot('equities', 'AAPL', ['1d']), /Request to https:\/\/api\.twelvedata\.com\/time_series\?.* failed: 503/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.TWELVE_DATA_API_KEY;
    else process.env.TWELVE_DATA_API_KEY = originalKey;
  }
});

const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchFinnhubSnapshot, normalizeSymbol } = require('../../../../../backend/data/providers/general_providers/finnhub.ts');

test('Finnhub builds FX request and converts provider arrays into ordered OHLCV candles', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.FINNHUB_API_KEY;
  process.env.FINNHUB_API_KEY = 'fixture-key';
  const requests: URL[] = [];
  globalThis.fetch = async (input) => {
    requests.push(new URL(String(input)));
    return new Response(JSON.stringify({ s: 'ok', t: [1717005600, 1717002000, 1717009200], o: [1.2, 1.1, 'bad'], h: [1.25, 1.15, 3], l: [1.15, 1.05, 2], c: [1.22, 1.12, 2.5], v: [110, 100, 1] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    assert.equal(normalizeSymbol('fx', 'EURUSD'), 'OANDA:EUR_USD');
    const rows = await fetchFinnhubSnapshot('fx', 'EURUSD', ['1h', '4h'], { startTime: 1717000000000, endTime: 1717010000000 });
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.origin, 'https://finnhub.io');
    assert.equal(requests[0]?.pathname, '/api/v1/forex/candle');
    assert.equal(requests[0]?.searchParams.get('symbol'), 'OANDA:EUR_USD');
    assert.equal(requests[0]?.searchParams.get('resolution'), '60');
    assert.equal(requests[0]?.searchParams.get('from'), '1717000000');
    assert.equal(requests[0]?.searchParams.get('to'), '1717010000');
    assert.equal(requests[0]?.searchParams.get('token'), 'fixture-key');
    assert.deepEqual(rows.map(({ timestamp, open, high, low, close, volume, provider, symbol }: Record<string, any>) => ({ timestamp, open, high, low, close, volume, provider, symbol })), [
      { timestamp: new Date(Date.UTC(2024, 4, 29, 16)).toISOString(), open: 1.1, high: 1.25, low: 1.05, close: 1.22, volume: 210, provider: 'finnhub', symbol: 'EURUSD' },
      { timestamp: new Date(1717002000 * 1000).toISOString(), open: 1.1, high: 1.15, low: 1.05, close: 1.12, volume: 100, provider: 'finnhub', symbol: 'EURUSD' },
      { timestamp: new Date(1717005600 * 1000).toISOString(), open: 1.2, high: 1.25, low: 1.15, close: 1.22, volume: 110, provider: 'finnhub', symbol: 'EURUSD' },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.FINNHUB_API_KEY;
    else process.env.FINNHUB_API_KEY = originalKey;
  }
});

test('Finnhub preserves missing-key and provider-status behavior', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.FINNHUB_API_KEY;
  delete process.env.FINNHUB_API_KEY;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response(JSON.stringify({ s: 'no_data' }), { status: 200 }); };
  try {
    assert.deepEqual(await fetchFinnhubSnapshot('equities', 'AAPL', ['1d']), []);
    assert.equal(calls, 0);
    process.env.FINNHUB_API_KEY = 'fixture-key';
    assert.deepEqual(await fetchFinnhubSnapshot('equities', 'AAPL', ['1d']), []);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.FINNHUB_API_KEY;
    else process.env.FINNHUB_API_KEY = originalKey;
  }
});

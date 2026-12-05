const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchBinanceBaseCandles } = require('../../../../../backend/data/providers/crypto_exchanges/binance.ts');

test('Binance maps and sorts recorded kline rows using the legacy request parameters', async () => {
  const originalFetch = globalThis.fetch;
  const requests: URL[] = [];
  globalThis.fetch = async (input) => {
    requests.push(new URL(String(input)));
    return new Response(JSON.stringify([
      [2000, '2', '3', '1', '2.5', '10'],
      [1000, '1', '2', '0.5', '1.5', '5'],
    ]), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    assert.deepEqual(await fetchBinanceBaseCandles('btcusdt', 2, '1h', 1000, 3000), [
      { openTime: 1000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 5 },
      { openTime: 2000, open: 2, high: 3, low: 1, close: 2.5, volume: 10 },
    ]);
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.searchParams.get('symbol'), 'BTCUSDT');
    assert.equal(requests[0]?.searchParams.get('interval'), '1h');
    assert.equal(requests[0]?.searchParams.get('startTime'), '1000');
    assert.equal(requests[0]?.searchParams.get('endTime'), '3000');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Binance preserves the empty-history error', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('[]', { status: 200 });
  try {
    await assert.rejects(fetchBinanceBaseCandles('BTCUSDT'), /No Binance candles returned for BTCUSDT/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

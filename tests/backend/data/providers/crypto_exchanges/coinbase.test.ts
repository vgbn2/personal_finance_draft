const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchCoinbaseBaseCandles } = require('../../../../../backend/data/providers/crypto_exchanges/coinbase.ts');

test('Coinbase maps product, interval, and positional candle data using offline Response', async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = '';
  globalThis.fetch = async (input) => {
    requestedUrl = String(input);
    return new Response(JSON.stringify([[2, 10, 13, 11, 12, 5], [1, 8, 10, 9, 9.5, 3]]), { status: 200 });
  };
  try {
    const candles = await fetchCoinbaseBaseCandles('BTCUSDT', 10, '5m', 1000, 2000);
    const url = new URL(requestedUrl);
    assert.equal(url.pathname, '/products/BTC-USD/candles');
    assert.equal(url.searchParams.get('granularity'), '300');
    assert.equal(url.searchParams.get('start'), new Date(1000).toISOString());
    assert.deepEqual(candles, [
      { openTime: 1000, open: 9, high: 10, low: 8, close: 9.5, volume: 3 },
      { openTime: 2000, open: 11, high: 13, low: 10, close: 12, volume: 5 },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

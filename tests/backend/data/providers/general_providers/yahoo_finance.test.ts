const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchYahooBaseCandles } = require('../../../../../backend/data/providers/general_providers/yahoo_finance.ts');

test('Yahoo maps quote arrays, skips incomplete rows, and sorts timestamps', async () => {
  const originalFetch = globalThis.fetch;
  let request: URL | undefined;
  globalThis.fetch = async (input) => {
    request = new URL(String(input));
    return new Response(JSON.stringify({ chart: { result: [{
      timestamp: [20, 10, 30],
      indicators: { quote: [{
        open: [2, 1, null], high: [3, 2, 4], low: [1, 0.5, 3],
        close: [2.5, 1.5, 3.5], volume: [10, null, 12],
      }] },
    }] } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    assert.deepEqual(await fetchYahooBaseCandles('BRK/B', '1h', 7), [
      { openTime: 10_000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 0 },
      { openTime: 20_000, open: 2, high: 3, low: 1, close: 2.5, volume: 10 },
    ]);
    assert.equal(request?.pathname.endsWith('/BRK%2FB'), true);
    assert.equal(request?.searchParams.get('range'), '7d');
    assert.equal(request?.searchParams.get('interval'), '1h');
    assert.equal(request?.searchParams.get('includePrePost'), 'false');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Yahoo preserves the missing-result error', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"chart":{"result":null}}', { status: 200 });
  try {
    await assert.rejects(fetchYahooBaseCandles('SPY'), /Yahoo chart response missing result for SPY/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

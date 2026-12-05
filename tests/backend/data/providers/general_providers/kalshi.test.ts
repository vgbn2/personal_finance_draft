const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchKalshiPredictionEvent } = require('../../../../../backend/data/providers/macro_economics/alternative.ts');

test('Kalshi event response is fetched and decoded by the shared JSON transport', async () => {
  const originalFetch = globalThis.fetch;
  const requests: URL[] = [];
  globalThis.fetch = async (input) => {
    requests.push(new URL(String(input)));
    return new Response(JSON.stringify({ event: { event_ticker: 'FED-26', title: 'Fed rate decision' }, markets: [{ ticker: 'FED-26-YES', yes_bid: 54 }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const payload = await fetchKalshiPredictionEvent('FED-26');
    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.hostname, 'external-api.kalshi.com');
    assert.equal(requests[0]!.pathname, '/trade-api/v2/events/FED-26');
    assert.deepEqual(payload, { event: { event_ticker: 'FED-26', title: 'Fed rate decision' }, markets: [{ ticker: 'FED-26-YES', yes_bid: 54 }] });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

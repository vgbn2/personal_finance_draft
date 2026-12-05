const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchFrankfurterFx, fetchFrankfurterHistory, resolveCurrencyPair } = require('../../../../../backend/data/providers/general_providers/frankfurter.ts');

test('Frankfurter normalizes pairs and maps latest quote with its source URL', async () => {
  const originalFetch = globalThis.fetch;
  let request: URL | undefined;
  globalThis.fetch = async (input) => {
    request = new URL(String(input));
    return new Response(JSON.stringify({ date: '2026-05-01', rates: { EUR: 0.92 } }), { status: 200 });
  };
  try {
    assert.deepEqual(resolveCurrencyPair(' usd/eur '), { base: 'USD', quote: 'EUR', symbol: 'USDEUR' });
    assert.deepEqual(await fetchFrankfurterFx('usd/eur'), {
      family: 'fx', provider: 'frankfurter', symbol: 'USDEUR', timeframe: '1d', timestamp: '2026-05-01T00:00:00.000Z',
      close: 0.92, price: 0.92, source: 'frankfurter', source_url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR',
    });
    assert.equal(request?.searchParams.get('symbols'), 'EUR');
  } finally { globalThis.fetch = originalFetch; }
});

test('Frankfurter retries legacy endpoint and maps history candles', async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    if (url.includes('frankfurter.dev')) return new Response('', { status: 503 });
    return new Response(JSON.stringify({ rates: { '2026-05-01': { EUR: '0.92' } } }), { status: 200 });
  };
  try {
    const rows = await fetchFrankfurterHistory('USDEUR', 10);
    assert.equal(requests.length, 2);
    assert.match(requests[1]!, /frankfurter\.app/);
    assert.equal(rows[0]?.close, 0.92);
    assert.equal(rows[0]?.open, 0.92);
    assert.equal(rows[0]?.source_url, requests[1]);
    assert.throws(() => resolveCurrencyPair('USD'), /Unsupported FX symbol format: USD/);
  } finally { globalThis.fetch = originalFetch; }
});

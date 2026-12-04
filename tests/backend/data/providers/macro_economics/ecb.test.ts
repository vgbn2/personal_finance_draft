const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchEcbFx, fetchEcbHistory } = require('../../../../../backend/data/providers/macro_economics/ecb.ts');

test('ECB latest fetch maps a real JSON response, numerically coerces the rate, and preserves the FX record', async () => {
  const originalFetch = globalThis.fetch;
  let request: URL | undefined;
  globalThis.fetch = async (input) => {
    request = new URL(String(input));
    return new Response(JSON.stringify({ date: '2026-05-01', rates: { EUR: '0.92' } }), { status: 200 });
  };
  try {
    assert.deepEqual(await fetchEcbFx(' usdEUR '), {
      family: 'fx', provider: 'ecb', symbol: 'USDEUR', timeframe: '1d', timestamp: '2026-05-01T00:00:00.000Z',
      close: 0.92, price: 0.92, source: 'ecb-frankfurter',
    });
    assert.equal(request?.toString(), 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('ECB history maps real response rows and retains invalid-pair and missing-rates errors', async () => {
  const originalFetch = globalThis.fetch;
  let request: URL | undefined;
  globalThis.fetch = async (input) => {
    request = new URL(String(input));
    return new Response(JSON.stringify({ rates: { '2026-05-01': { EUR: '0.92' } } }), { status: 200 });
  };
  try {
    const rows = await fetchEcbHistory('USDEUR', 10);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], {
      family: 'fx', provider: 'ecb', symbol: 'USDEUR', timeframe: '1d', timestamp: '2026-05-01T00:00:00.000Z',
      open: 0.92, high: 0.92, low: 0.92, close: 0.92, price: 0.92, volume: 0, source: 'ecb-frankfurter',
    });
    assert.match(request?.toString() ?? '', /^https:\/\/api\.frankfurter\.dev\/v1\/\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}\?base=USD&symbols=EUR$/);
    await assert.rejects(fetchEcbFx('USD'), /Invalid FX pair: USD/);
  } finally {
    globalThis.fetch = originalFetch;
  }

  globalThis.fetch = async () => new Response(JSON.stringify({}), { status: 200 });
  try {
    await assert.rejects(fetchEcbHistory('USDEUR'), /ECB history fetch failed: No historical rates returned/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

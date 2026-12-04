const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchAlpacaBaseCandles, normalizeAlpacaArgs } = require('../../../../../backend/data/providers/general_providers/alpaca.ts');

test('Alpaca normalizes overloads and maps paginated bars from offline Response payloads', async () => {
  assert.deepEqual(normalizeAlpacaArgs('SPY', '5m', 'bad'), { symbol: 'SPY', timeframe: '5m', limit: 10000, startTs: null, endTs: null });
  assert.deepEqual(normalizeAlpacaArgs('SPY', 0, '1Day'), { symbol: 'SPY', timeframe: '1Day', limit: 1000, startTs: null, endTs: null });
  const savedEnv = { ...process.env };
  const originalFetch = globalThis.fetch;
  const urls: URL[] = [];
  Object.assign(process.env, { ALPACA_PAPER_API_KEY: 'offline-key', ALPACA_PAPER_SECRET_KEY: 'offline-secret' });
  globalThis.fetch = async (input, init) => {
    urls.push(new URL(String(input)));
    assert.equal(new Headers(init?.headers).get('APCA-API-KEY-ID'), 'offline-key');
    const page = urls.length === 1
      ? { bars: { SPY: [{ t: '2026-01-02T00:00:00Z', o: 2, h: 3, l: 1, c: 2.5, v: 7 }] }, next_page_token: 'next' }
      : { bars: { SPY: [{ t: '2026-01-01T00:00:00Z', o: 1, h: 2, l: 0, c: 1.5, v: 4 }] }, next_page_token: null };
    return new Response(JSON.stringify(page), { status: 200 });
  };
  try {
    const candles = await fetchAlpacaBaseCandles('SPY', 2, '1d');
    assert.equal(urls.length, 2);
    assert.equal(urls[0]?.searchParams.get('timeframe'), '1Day');
    assert.equal(urls[1]?.searchParams.get('page_token'), 'next');
    assert.deepEqual(candles.map((bar: Record<string, any>) => bar.close), [1.5, 2.5]);
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
  }
});

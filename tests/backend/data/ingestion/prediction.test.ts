const test = require('node:test');
const assert = require('node:assert/strict');
const {
  bucketTicksToOhlcv,
  fetchKalshiPredictionMarket,
  fetchGoogleCustomSearchInterest,
  fetchPolymarketHistoricalPrices,
  fetchPolymarketPriceHistory,
  fetchPredictionInterestSignal,
  parsePolymarketTokenIds,
  resolveTunableRegressionFidelity,
} = require('../../../../backend/scripts/data_ops/ingest_market_data/providers/prediction.ts');

test('Gamma market tokens and CLOB history flow through candle conversion without changing numeric null handling', async () => {
  const originalFetch = globalThis.fetch;
  const requests: URL[] = [];
  const base = Date.UTC(2026, 0, 1) / 1000;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    requests.push(url);
    if (url.hostname === 'gamma-api.polymarket.com') {
      return new Response(JSON.stringify([{
        id: 'market-1', question: 'Will recession happen?', active: true, volume: 'bad', liquidity: '25',
        clobTokenIds: '["token-yes","token-no"]', endDate: '2026-12-31T00:00:00.000Z',
      }]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ history: [
      { t: base, p: 0.41, volume: '7', open_interest: 'bad' },
      { t: base + 60, p: 0.45, volume: '3', open_interest: '12' },
      { t: base + 120, p: 'bad', volume: '1' },
    ] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const records = await fetchPolymarketHistoricalPrices('us_recession_prob', {}, { timeframe: '1m', maxTokens: 1 });
    assert.equal(requests.length, 2, 'one Gamma market response then one CLOB history response');
    assert.equal(requests[0]!.hostname, 'gamma-api.polymarket.com');
    assert.equal(requests[1]!.searchParams.get('market'), 'token-yes');
    assert.equal(records.length, 2, 'malformed numeric close is excluded by the canonical conversion filter');
    assert.deepEqual(records.map((record: Record<string, any>) => ({ market_id: record.market_id, token_id: record.token_id, timeframe: record.timeframe, timestamp: record.timestamp, open: record.open, high: record.high, low: record.low, close: record.close, volume: record.volume, open_interest: record.open_interest })), [
      { market_id: 'market-1', token_id: 'token-yes', timeframe: '1m', timestamp: '2026-01-01T00:00:00.000Z', open: 0.41, high: 0.41, low: 0.41, close: 0.41, volume: 7, open_interest: null },
      { market_id: 'market-1', token_id: 'token-yes', timeframe: '1m', timestamp: '2026-01-01T00:01:00.000Z', open: 0.45, high: 0.45, low: 0.45, close: 0.45, volume: 3, open_interest: 12 },
    ]);
    assert.deepEqual(parsePolymarketTokenIds({ clob_token_ids: '["x","x","y"]' }), ['x', 'y']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Google search fixture retains metric formula and redacts credentials from the recorded source URL', async () => {
  const prior = {
    key: process.env.GOOGLE_API_KEY,
    cx: process.env.GOOGLE_CSE_ID,
    altKey: process.env.GOOGLE_CUSTOM_SEARCH_API_KEY,
    altCx: process.env.GOOGLE_CUSTOM_SEARCH_ENGINE_ID,
  };
  const originalFetch = globalThis.fetch;
  const requests: URL[] = [];
  process.env.GOOGLE_API_KEY = 'fixture-only-key';
  process.env.GOOGLE_CSE_ID = 'fixture-only-cx';
  delete process.env.GOOGLE_CUSTOM_SEARCH_API_KEY;
  delete process.env.GOOGLE_CUSTOM_SEARCH_ENGINE_ID;
  globalThis.fetch = async (input) => {
    requests.push(new URL(String(input)));
    return new Response(JSON.stringify({ searchInformation: { totalResults: '99' }, items: [{ title: 'US recession probability outlook' }, { snippet: 'other' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const record = await fetchPredictionInterestSignal('us_recession_prob');
    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.searchParams.get('q'), 'us recession prob');
    assert.equal(requests[0]!.searchParams.get('num'), '10');
    assert.equal(record.family, 'sentiment');
    assert.equal(record.symbol, 'us_recession_prob');
    assert.equal(record.search_total_results, 99);
    assert.equal(record.result_count, 2);
    assert.equal(record.value, Number((Math.log10(100) / 10 + 2 / 50 + 1 / 20).toFixed(3)));
    assert.match(String(record.source_url), /key=REDACTED/);
    assert.match(String(record.source_url), /cx=REDACTED/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of Object.entries({ GOOGLE_API_KEY: prior.key, GOOGLE_CSE_ID: prior.cx, GOOGLE_CUSTOM_SEARCH_API_KEY: prior.altKey, GOOGLE_CUSTOM_SEARCH_ENGINE_ID: prior.altCx })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('Kalshi event market conversion retains source percentage normalization and null numeric fields', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    ticker: 'FED-26-YES', event_ticker: 'FED-26', title: 'Rate decision', yes_bid: 45, yes_ask: 55,
    volume_fp: 'bad', volume_24h_fp: '3.5', open_interest_fp: null,
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    const record = await fetchKalshiPredictionMarket('FED-26');
    assert.equal(record?.value, 0.5);
    assert.equal(record?.volume_fp, null);
    assert.equal(record?.volume_24h_fp, 3.5);
    assert.equal(record?.open_interest_fp, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('archive tick helper preserves established OHLCV behavior', async () => {
  const candles = bucketTicksToOhlcv([
    { t: 1_767_225_600, p: 0.4, v: 2 },
    { t: 1_767_225_630, p: 0.6, v: 3 },
  ], 60, { forwardFill: false });
  assert.equal(candles.length, 1);
  assert.equal(candles[0]!.open, 0.4);
  assert.equal(candles[0]!.high, 0.6);
  assert.equal(candles[0]!.low, 0.4);
  assert.equal(candles[0]!.close, 0.6);
  assert.equal(candles[0]!.volume, 5);
  const fidelity = resolveTunableRegressionFidelity('2026-01-01', '2026-02-01');
  assert.ok(fidelity.stepSeconds > 0);
  const empty = await fetchPolymarketPriceHistory('', {});
  assert.deepEqual(empty, { payload: { history: [] }, sourceUrl: '' });
});

test('Google interest requires configured credentials before transport', async () => {
  const previousKey = process.env.GOOGLE_API_KEY;
  const previousCx = process.env.GOOGLE_CSE_ID;
  const previousAltKey = process.env.GOOGLE_CUSTOM_SEARCH_API_KEY;
  const previousAltCx = process.env.GOOGLE_CUSTOM_SEARCH_ENGINE_ID;
  delete process.env.GOOGLE_API_KEY;
  delete process.env.GOOGLE_CSE_ID;
  delete process.env.GOOGLE_CUSTOM_SEARCH_API_KEY;
  delete process.env.GOOGLE_CUSTOM_SEARCH_ENGINE_ID;
  try {
    await assert.rejects(fetchGoogleCustomSearchInterest('test'), /credentials not configured/);
  } finally {
    for (const [name, value] of Object.entries({ GOOGLE_API_KEY: previousKey, GOOGLE_CSE_ID: previousCx, GOOGLE_CUSTOM_SEARCH_API_KEY: previousAltKey, GOOGLE_CUSTOM_SEARCH_ENGINE_ID: previousAltCx })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

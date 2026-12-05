'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  fetchClobPriceHistory,
  fetchPolymarketV2TradesHistory,
  buildPriceSeries,
  normalizePriceHistory,
  DATA_API_BASE,
} = require('../../../../backend/data/storage/polymarket_history.ts');

test('DATA_API_BASE points to Polymarket Data API v2', () => {
  assert.equal(DATA_API_BASE, 'https://data-api.polymarket.com/v2');
});

test('normalizePriceHistory parses Polymarket v2 trade records into sorted price points', () => {
  const v2Trades = [
    {
      proxy_wallet: '0x123',
      side: 'SELL',
      token_id: 'tok-1',
      condition_id: '0xabc',
      size: 100,
      price: 0.89,
      timestamp: 1794028176,
      outcome: 'Yes',
    },
    {
      proxy_wallet: '0x456',
      side: 'BUY',
      token_id: 'tok-1',
      condition_id: '0xabc',
      size: 50,
      price: 0.95,
      timestamp: 1794028300,
      outcome: 'Yes',
    },
  ];

  const normalized = normalizePriceHistory(v2Trades, 'polymarket_v2_trades');
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].t, 1794028176);
  assert.equal(normalized[0].p, 0.89);
  assert.equal(normalized[0].source, 'polymarket_v2_trades');
  assert.equal(normalized[1].t, 1794028300);
  assert.equal(normalized[1].p, 0.95);

  const series = buildPriceSeries(normalized);
  assert.equal(series.length, 2);
  assert.equal(series[0]!.price, 0.89);
  assert.equal(series[1]!.price, 0.95);
});

test('fetchPolymarketV2TradesHistory requires conditionId', async () => {
  const res = await fetchPolymarketV2TradesHistory(null!);
  assert.equal(res.ok, false);
  assert.match(res.error ?? '', /Missing conditionId/);
});

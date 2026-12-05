const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_PROVIDER_PRIORITY,
  externalQuoteRejection,
  inferFamily,
  normalizeExternalQuotePayload,
  normalizeExternalQuotePayloadWithReport,
  normalizeExternalQuoteRecord,
  normalizeFamily,
  normalizeProvider,
  normalizeSymbol,
  providerRank,
  quoteIdentity,
  selectPreferredQuoteRecords,
  summarizeExternalQuoteRejections,
} = require('../../../../backend/data/ingestion/symbols/quote_router.ts');

test('normalizes provider, family, and source symbols using the original aliases and suffix rules', () => {
  assert.equal(normalizeProvider(' MT5 '), 'mt5');
  assert.equal(normalizeFamily('Stocks'), 'equities');
  assert.equal(normalizeFamily('FX'), 'fx');
  assert.equal(normalizeFamily('custom'), 'custom');
  assert.equal(normalizeFamily(null), null);
  assert.equal(normalizeSymbol('BTC-USD', 'crypto'), 'BTCUSDT');
  assert.equal(normalizeSymbol('BTCUSDT', 'crypto'), 'BTCUSDT');
  assert.equal(normalizeSymbol('BTCUSDT', 'equities'), 'BTCUSD');
  assert.equal(normalizeSymbol('AAPL.US', 'equities'), 'AAPL');
  assert.equal(normalizeSymbol('VCB.VN'), 'VCB');
  assert.equal(normalizeSymbol('GC=F'), 'XAUUSD');
  assert.equal(normalizeSymbol('US500', 'indices'), 'SPX');
  assert.equal(inferFamily('EURUSD'), 'fx');
  assert.equal(inferFamily('BTCUSD'), 'crypto');
  assert.equal(inferFamily('SPX'), 'indices');
  assert.equal(inferFamily('AAPL'), 'equities');
});

test('uses rank first, then provider bar depth, quality, and volume while preserving identity order', () => {
  assert.deepEqual(DEFAULT_PROVIDER_PRIORITY, {
    headway_mt5: 101, mt5: 100, webull: 92, alpaca: 88, polygon: 86, binance: 82,
    coinbase: 80, stooq: 62, yahoo: 58, fred: 55, default: 10,
  });
  assert.equal(providerRank('MT5'), 100);
  assert.equal(providerRank('unlisted'), 10);
  assert.equal(providerRank('unlisted', { custom: 4 }), 0);
  const at = '2026-05-19T10:00:00.000Z';
  const yahoo = { symbol: 'AAPL.US', family: 'equities', timeframe: '1m', timestamp: at, provider: 'yahoo', close: 100 };
  const mt5 = { ...yahoo, symbol: 'AAPL', provider: 'mt5', close: 101 };
  const source = [yahoo, mt5];
  const selected = selectPreferredQuoteRecords(source);
  assert.equal(selected.length, 1);
  assert.equal(selected[0], mt5);
  assert.equal(quoteIdentity(yahoo), quoteIdentity(mt5));
  const customPriority = selectPreferredQuoteRecords([
    { ...yahoo, provider: 'alpha', quality_score: 1 },
    { ...yahoo, provider: 'beta', quality_score: 90 },
  ], { providerPriority: { alpha: 2, beta: 2, default: 0 } });
  assert.equal(customPriority[0]?.provider, 'beta');
});

test('normalizes quote rows and reports original rejection categories and row indexes', () => {
  const result = normalizeExternalQuotePayloadWithReport({
    ticks: [
      { provider: ' MT5 ', family: 'equities', symbol: 'AAPL.US', timestamp: '2026-05-19T10:00:00Z', bid: 99.9, ask: 100.1 },
      { family: 'equities', symbol: 'MSFT.US', timestamp: 'not-a-date', bid: 399.9, ask: 400.1 },
      { family: 'equities', symbol: 'NVDA', timestamp: '2026-05-19T10:00:00Z' },
      { family: 'equities', timestamp: '2026-05-19T10:00:00Z', bid: 1, ask: 2 },
      null,
    ],
  }, 'Yahoo');
  assert.deepEqual(result.report, {
    input_rows: 5,
    usable_records: 1,
    rejected_records: 4,
    rejection_reasons: { invalid_timestamp: 1, missing_price: 1, missing_symbol: 1, invalid_row: 1 },
  });
  assert.deepEqual(result.rejected.map(({ row_index, provider, symbol, reason }: Record<string, any>) => ({ row_index, provider, symbol, reason })), [
    { row_index: 1, provider: 'yahoo', symbol: 'MSFT.US', reason: 'invalid_timestamp' },
    { row_index: 2, provider: 'yahoo', symbol: 'NVDA', reason: 'missing_price' },
    { row_index: 3, provider: 'yahoo', symbol: null, reason: 'missing_symbol' },
    { row_index: 4, provider: 'yahoo', symbol: null, reason: 'invalid_row' },
  ]);
  assert.deepEqual(result.records[0], {
    family: 'equities', provider: 'mt5', symbol: 'AAPL', timeframe: 'tick',
    timestamp: '2026-05-19T10:00:00.000Z', open: 100, high: 100, low: 100, close: 100,
    volume: 0, bid: 99.9, ask: 100.1, last: 100, quote_type: 'tick',
    source: 'mt5-quote-import', source_url: 'mt5://local-quote-export',
  });
  assert.deepEqual(normalizeExternalQuotePayload({ ticks: [] }, 'test'), []);
  assert.equal(externalQuoteRejection({}, 'x'), 'missing_symbol');
  assert.equal(externalQuoteRejection({ symbol: 'X', timestamp: 'bad' }, 'x'), 'invalid_timestamp');
  assert.equal(externalQuoteRejection({ symbol: 'X', timestamp: '2026-01-01', bid: 2, ask: 4 }, 'x'), 'unknown_x');
  assert.deepEqual(summarizeExternalQuoteRejections([{ row_index: 0, provider: 'x', symbol: null, reason: 'bad' }]), { bad: 1 });
});

test('normalizes records with fallback OHLC, date, period, price, and volume fields', () => {
  const record = normalizeExternalQuoteRecord({
    ticker: 'BTC/USD', family: 'crypto', date: '2026-01-01T00:00:00Z', price: '10', last_size: '3', period: '1m',
  }, 'provider');
  assert.deepEqual(record, {
    family: 'crypto', provider: 'provider', symbol: 'BTCUSDT', timeframe: '1m',
    timestamp: '2026-01-01T00:00:00.000Z', open: 10, high: 10, low: 10, close: 10,
    volume: 3, bid: null, ask: null, last: 10, quote_type: 'bar',
    source: 'provider-quote-import', source_url: 'provider://local-quote-export',
  });
  assert.equal(normalizeExternalQuoteRecord('bad', 'x'), null);
  assert.equal(normalizeExternalQuoteRecord({ symbol: 'AAPL', timestamp: 'bad', last: 1 }, 'x'), null);
});

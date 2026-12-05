const test = require('node:test');
const assert = require('node:assert/strict');
const {
  CANONICAL_MARKET_FAMILIES,
  FAMILY_BASE_TIMEFRAME,
  FAMILY_PROVIDER,
  PRICE_BEARING_FAMILIES,
  alpacaEquity5mSkipReason,
  buildWriterJobUniverse,
  equityUniverseEntries,
  resolveConfiguredMarketUniverse,
} = require('../../../../backend/data/ingestion/symbols/configured_universe.ts');

type AnyRecord = Record<string, any>;

test('configured universe deduplicates exact identities and reports unsupported/non-price entries', () => {
  const universe = resolveConfiguredMarketUniverse({
    crypto: { enabled: true, symbols: ['btcusdt', 'BTCUSDT'] },
    equities: {
      enabled: true,
      symbols: ['SPX', 'VCB'],
      universe_matrix: { grid: { USA: { indices: ['SPX'], malformed: ['../unsafe'] }, VN: { financials: ['VCB'] } } },
    },
    indices: { enabled: true, symbols: ['SPX'] },
    commodities: { enabled: true, symbols: ['NO_PROVIDER_MAPPING'] },
    fx: { enabled: false, symbols: ['EURUSD'] },
    pmi: { enabled: true, series: ['manufacturing', 'services'] },
    weather: { enabled: true, locations: ['north', 'south'], metrics: ['temp', 'rain'] },
  });
  assert.deepEqual(universe.instruments.map(({ instrument_id }: AnyRecord) => instrument_id), [
    'crypto:BTCUSDT', 'equities:SPX', 'indices:SPX',
  ]);
  assert.deepEqual(universe.counts, {
    configured_price_bearing_total: 6,
    price_bearing_total: 3,
    excluded_price_bearing_total: 3,
    not_price_bearing_total: 6,
    exclusion_entries: 5,
  });
  assert.ok(universe.exclusions.some(({ reason }: AnyRecord) => reason === 'unsafe_or_malformed_symbol'));
  assert.ok(universe.exclusions.some(({ reason }: AnyRecord) => reason === 'unsupported_writer_market'));
  assert.ok(universe.exclusions.some(({ reason }: AnyRecord) => reason === 'missing_provider_symbol_mapping'));
  assert.ok(universe.exclusions.some(({ family, configured_items }: AnyRecord) => family === 'weather' && configured_items === 4));
});

test('nested market grid preserves invalid order and rejects symbols assigned to conflicting markets', () => {
  const config = {
    equities: {
      enabled: true,
      symbols: ['aapl', '../flat-invalid', 'AAPL'],
      universe_matrix: { grid: { USA: { technology: ['AAPL', '../grid-invalid'] }, VN: { technology: ['AAPL'] } } },
    },
  };
  const universe = resolveConfiguredMarketUniverse(config);
  assert.deepEqual(universe.instruments, []);
  assert.deepEqual(universe.exclusions.map(({ symbol, reason, detail }: AnyRecord) => ({ symbol, reason, detail })), [
    { symbol: '../flat-invalid', reason: 'unsafe_or_malformed_symbol', detail: undefined },
    { symbol: '../grid-invalid', reason: 'unsafe_or_malformed_symbol', detail: undefined },
    { symbol: 'AAPL', reason: 'ambiguous_market_configuration', detail: 'symbol is assigned to multiple markets: USA,VN' },
  ]);
  assert.deepEqual(equityUniverseEntries(config.equities), [
    { symbol: 'AAPL', market: null, market_conflict: ['USA', 'VN'] },
  ]);
  assert.equal(alpacaEquity5mSkipReason({ symbol: 'AAPL', market: null, market_conflict: ['USA', 'VN'] }),
    'symbol is assigned to multiple markets: USA,VN');
  assert.deepEqual(resolveConfiguredMarketUniverse({
    equities: { enabled: true, universe_matrix: { grid: ['not', 'a', 'grid'] } },
  }).instruments, []);
  assert.deepEqual(resolveConfiguredMarketUniverse({
    equities: { enabled: true, universe_matrix: { grid: { USA: ['not', 'sector', 'map'] } } },
  }).instruments, []);
});

test('exports canonical family/base-grain constants and emits filtered writer jobs with configured timeframes', () => {
  assert.deepEqual(PRICE_BEARING_FAMILIES, ['crypto', 'equities', 'indices', 'commodities', 'fx', 'prediction_market']);
  assert.deepEqual(CANONICAL_MARKET_FAMILIES, ['crypto', 'equities', 'indices', 'commodities', 'fx', 'macro', 'prediction_market']);
  assert.deepEqual(FAMILY_BASE_TIMEFRAME, {
    crypto: '1m', equities: '1m', indices: '5m', commodities: '5m', fx: '5m', prediction_market: '1h',
  });
  assert.deepEqual(FAMILY_PROVIDER, {
    crypto: 'binance', equities: 'alpaca', indices: 'yahoo', commodities: 'yahoo', fx: 'yahoo', prediction_market: 'polymarket',
  });
  const config = {
    crypto: { enabled: true, symbols: ['BTCUSDT', 'ETHUSDT'], timeframes: [' 1m ', '5m', '1m', ''] },
    equities: {
      enabled: true, symbols: ['AAPL', 'VCB'],
      universe_matrix: { grid: { USA: { technology: ['AAPL'] }, VN: { financials: ['VCB'] } } },
      timeframes: ['1m', '1h'],
    },
    indices: { enabled: true, symbols: ['SPX'], timeframes: ['5m'] },
    commodities: { enabled: true, symbols: ['XAUUSD'] },
    fx: { enabled: true, symbols: ['EURUSD'] },
  };
  assert.deepEqual(buildWriterJobUniverse(config, ['crypto', 'indices']), [
    { symbol: 'BTCUSDT', family: 'crypto', baseTf: '1m', timeframes: ['1m', '5m'] },
    { symbol: 'ETHUSDT', family: 'crypto', baseTf: '1m', timeframes: ['1m', '5m'] },
    { symbol: 'SPX', family: 'indices', baseTf: '5m', timeframes: ['5m'] },
  ]);
  assert.deepEqual(buildWriterJobUniverse(config).map(({ family, symbol, baseTf }: AnyRecord) => `${family}:${symbol}:${baseTf}`), [
    'crypto:BTCUSDT:1m', 'crypto:ETHUSDT:1m', 'equities:AAPL:1m',
    'indices:SPX:5m', 'commodities:XAUUSD:5m', 'fx:EURUSD:5m',
  ]);
});

test('rejects unsafe symbols and preserves provider-map and prediction-market selection rules', () => {
  const result = resolveConfiguredMarketUniverse({
    indices: { symbols: ['SPX', 'NO_INDEX', '../bad'] },
    fx: { symbols: ['EURUSD', 'NO_FX'] },
    prediction_market: { events: ['event-1', 'EVENT-1'], symbols: ['ignored'] },
  });
  assert.deepEqual(result.instruments.map(({ instrument_id }: AnyRecord) => instrument_id), [
    'indices:SPX', 'fx:EURUSD', 'prediction_market:EVENT-1',
  ]);
  assert.deepEqual(result.exclusions, [
    { family: 'indices', symbol: 'NO_INDEX', price_bearing: true, reason: 'missing_provider_symbol_mapping' },
    { family: 'indices', symbol: '../bad', price_bearing: true, reason: 'unsafe_or_malformed_symbol' },
    { family: 'fx', symbol: 'NO_FX', price_bearing: true, reason: 'missing_provider_symbol_mapping' },
  ]);
  assert.equal(result.instruments[0]?.currency_or_unit, 'points');
  assert.equal(result.instruments[1]?.currency_or_unit, 'USD');
  assert.equal(result.instruments[2]?.market, 'GLOBAL');
});

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  LIVE_BASE_URL, PAPER_BASE_URL, isAlpacaTradable, normalizeAlpacaPosition,
  resolveAlpacaSettings, toAlpacaTradeSymbol,
} = require('../../../../backend/execution/brokers/alpaca_env.ts');

test('Alpaca settings preserve paper/live scope and legacy-base matching', () => {
  assert.deepEqual(resolveAlpacaSettings({ ALPACA_PAPER_API_KEY: 'paper', ALPACA_PAPER_SECRET_KEY: 'secret' }), {
    baseUrl: PAPER_BASE_URL, keyId: 'paper', secretKey: 'secret', paper: true, credentialScope: 'paper',
  });
  assert.equal(resolveAlpacaSettings({ ALPACA_API_KEY: 'legacy', ALPACA_BASE_URL: PAPER_BASE_URL }, { paper: false }).keyId, null);
  assert.equal(resolveAlpacaSettings({ ALPACA_LIVE_API_KEY: 'live', ALPACA_LIVE_SECRET_KEY: 'secret' }, { paper: false }).baseUrl, LIVE_BASE_URL);
});

test('Alpaca symbol and position helpers preserve source normalization', () => {
  assert.equal(isAlpacaTradable('BTCUSDT'), true);
  assert.equal(isAlpacaTradable('BNBUSDT'), false);
  assert.equal(toAlpacaTradeSymbol('BTCUSDT'), 'BTC/USD');
  assert.deepEqual(normalizeAlpacaPosition({ symbol: 'BTC/USD', qty: '2', qty_available: '1', avg_entry_price: '10', market_value: '22', unrealized_pl: '2' }, { filled_at: 'then' }), {
    symbol: 'BTCUSD', quantity: 2, qty_available: 1, averagePrice: 10, marketValue: 22, unrealizedPl: 2, submittedAt: 'then',
  });
});

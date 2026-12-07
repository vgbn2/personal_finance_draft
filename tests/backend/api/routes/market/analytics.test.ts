const assert = require('node:assert/strict');
const test = require('node:test');
const analytics = require('../../../../../backend/api/routes/market/analytics.ts');
const backtest = require('../../../../../backend/api/routes/market/backtest.ts');

test('analytics delegates actual equity validation without launching backend work', () => {
  const payload = analytics.handle({ equity: 'not-a-number' });
  assert.equal(payload.ok, false);
  assert.equal(payload.type, 'analytics_summary');
  assert.equal(payload.stats.ok, false);
  assert.equal(analytics.status(payload), 503);
  assert.equal(analytics.status(null), 503);
  assert.equal(backtest.path, '/api/backtest');
  assert.equal(backtest.status({ ok: true }), 200);
  assert.equal(backtest.status({ ok: false }), 503);
});

const assert = require('node:assert/strict');
const test = require('node:test');
const { PROVIDER_PRIORITY } = require('../../../../backend/data/providers/providers.ts');

test('provider priority preserves the canonical precedence contract', () => {
  assert.deepEqual(PROVIDER_PRIORITY, {
    binance: 3,
    alpaca: 3,
    yahoo: 1,
    twelvedata: 1,
    frankfurter: 1,
    ecb: 1,
  });
  assert.equal(Object.isFrozen(PROVIDER_PRIORITY), true);
});

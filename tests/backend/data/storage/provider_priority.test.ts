import assert from 'node:assert/strict';
import test from 'node:test';
import { PROVIDER_PRIORITY } from '../../../../backend/data/providers/providers.ts';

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

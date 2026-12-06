const assert = require('node:assert/strict');
const test = require('node:test');
const { canLiveExecute } = require('../../../../backend/execution/brokers/capabilities.ts');

test('broker capability gate delegates permanent profile denial to runtime policy', () => {
  const gate = canLiveExecute('polymarket', {
    env: {
      LIVE_TRADING: 'true',
      SOVEREIGN_EXECUTION_AUTHORIZED: 'true',
      SOVEREIGN_RUNTIME_MODE: 'private-paper',
    },
  });

  assert.equal(gate.ok, false);
  if (!('policy' in gate)) throw new Error('known broker must return its evaluated policy');
  assert.equal(gate.policy.can_execute, false);
  assert.equal(gate.policy.research_only, true);
  assert.match(gate.reason, /private-paper/);
});

test('unknown broker capability fails closed without a policy result', () => {
  const gate = canLiveExecute('unlisted-broker', {});
  assert.deepEqual(gate, { ok: false, reason: 'Unknown broker: unlisted-broker' });
});

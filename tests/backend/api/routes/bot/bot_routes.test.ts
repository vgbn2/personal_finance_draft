const assert = require('node:assert/strict');
const test = require('node:test');
const cycleRoute = require('../../../../../backend/api/routes/bot/order_execution_cycle.ts');
const sellRoute = require('../../../../../backend/api/routes/bot/order_liquidation.ts');
const { buildPrincipal, CAPABILITIES } = require('../../../../../backend/api/auth/access_policy.ts');

test('bot cycle rejects non-POST requests before execution', () => {
  assert.deepEqual(cycleRoute.handle({ live: 'true' }, { req: { method: 'GET' } }), { ok: false, error: 'POST only' });
});

test('live bot cycle rejects a principal without live execution capability', () => {
  const principal = buildPrincipal({ authenticated: true, role: 'operator' });
  const priorPin = process.env.SOVEREIGN_TRADE_PIN;
  delete process.env.SOVEREIGN_TRADE_PIN;
  try {
    assert.deepEqual(cycleRoute.handle({ live: 'true' }, { req: { method: 'POST', sovereignPrincipal: principal } }), {
      ok: false,
      error: 'insufficient_live_execution_capability',
      required_capabilities: [CAPABILITIES.LIVE_EXECUTE],
    });
  } finally {
    if (priorPin === undefined) delete process.env.SOVEREIGN_TRADE_PIN;
    else process.env.SOVEREIGN_TRADE_PIN = priorPin;
  }
});

test('live cycle and liquidation reject a wrong configured PIN before execution', () => {
  const priorPin = process.env.SOVEREIGN_TRADE_PIN;
  process.env.SOVEREIGN_TRADE_PIN = 'test-pin-only';
  try {
    const owner = buildPrincipal({ authenticated: true, role: 'owner' });
    assert.deepEqual(cycleRoute.handle({ live: 'true', pin: 'wrong-pin' }, { req: { method: 'POST', sovereignPrincipal: owner } }), {
      ok: false,
      error: 'Unauthorized: valid Trade PIN required for live bot cycle execution',
    });
    assert.deepEqual(sellRoute.handle({ pin: 'wrong-pin' }, { req: { method: 'POST' } }), {
      ok: false,
      error: 'Unauthorized: valid Trade PIN required for bot sell execution',
    });
  } finally {
    if (priorPin === undefined) delete process.env.SOVEREIGN_TRADE_PIN;
    else process.env.SOVEREIGN_TRADE_PIN = priorPin;
  }
});

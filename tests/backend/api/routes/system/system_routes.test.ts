const assert = require('node:assert/strict');
const test = require('node:test');
const systemRoute = require('../../../../../backend/api/routes/system/system.ts');
const serviceHealthRoute = require('../../../../../backend/api/routes/system/service_health.ts');
const portfolioRoute = require('../../../../../backend/api/routes/system/portfolio.ts');
const killSwitchRoute = require('../../../../../backend/api/routes/system/kill_switch.ts');

test('system route descriptor retains source path and unconditional status', () => {
  assert.equal(systemRoute.path, '/api/system/status');
  assert.equal(systemRoute.status(), 200);
});

test('service-health route uses real local heartbeat reader and source status behavior', () => {
  assert.equal(serviceHealthRoute.path, '/api/system/service-health');
  assert.equal(serviceHealthRoute.status({ ok: true }), 200);
  assert.equal(serviceHealthRoute.status({ ok: false }), 503);
  assert.equal(serviceHealthRoute.status(null), 503);
  const response = serviceHealthRoute.handle();
  assert.equal(response.ok, true);
  assert.equal(response.type, 'service_health');
  const services = response.services as unknown[];
  const counts = response.counts as { total: number };
  assert.ok(Array.isArray(services));
  assert.equal(counts.total, services.length);
});

test('portfolio route retains source status mapping without triggering broker aggregation', () => {
  assert.equal(portfolioRoute.path, '/api/backend/portfolio');
  assert.equal(portfolioRoute.status({ ok: true }), 200);
  assert.equal(portfolioRoute.status({ ok: false }), 503);
  assert.equal(portfolioRoute.status(null), 503);
});

test('kill-switch route preserves status mapping and refuses non-POST mutations before dispatch', () => {
  assert.equal(killSwitchRoute.path, '/api/kill-switch');
  assert.equal(killSwitchRoute.status({ ok: true }), 200);
  assert.equal(killSwitchRoute.status({ ok: false }), 503);
  assert.equal(killSwitchRoute.status({ ok: false, error: 'Unauthorized: valid Trade PIN required' }), 401);
  const denied = killSwitchRoute.handle({ command: 'enable' }, { req: { method: 'GET' } });
  assert.deepEqual(denied, { ok: false, error: 'POST required for kill switch mutations' });
});

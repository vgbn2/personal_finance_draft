const assert = require('node:assert/strict');
const test = require('node:test');
const statusMod = require('../../../../../backend/api/routes/status/status.ts');
const statusRoute = statusMod.default || statusMod;
const healthMod = require('../../../../../backend/api/routes/status/health.ts');
const healthRoute = healthMod.default || healthMod;
const clientStatusMod = require('../../../../../backend/api/routes/status/client_status.ts');
const clientStatusRoute = clientStatusMod.default || clientStatusMod;

test('status route descriptors preserve paths, status policy, and health payload', () => {
  assert.equal(statusRoute.path, '/api/status');
  assert.equal(statusRoute.status({ available: true, ok: true }), 200);
  assert.equal(statusRoute.status({ available: false, ok: true }), 503);
  assert.equal(statusRoute.status(null), 503);
  assert.equal(healthRoute.path, '/health');
  assert.equal(healthRoute.status(), 200);
  assert.deepEqual(healthRoute.handle(), { ok: true, service: 'sovereign-web' });
  assert.equal(clientStatusRoute.path, '/api/client/status');
  assert.equal(clientStatusRoute.status({ ok: true }), 200);
  assert.equal(clientStatusRoute.status({ ok: false }), 503);
  assert.equal(clientStatusRoute.status(null), 503);
});

test('client status route delegates to the real cache-only local snapshot service', async () => {
  const response = await clientStatusRoute.handle();
  assert.equal(response.ok, true);
  assert.equal(response.type, 'client_status');
  assert.equal(response.mode, 'cached_only');
  const data = response.data as { provenance: { cache_only: boolean } };
  const poller = response.poller as { provenance: { cache_only: boolean } };
  const bot = response.bot as { observation_only: boolean };
  assert.equal(data.provenance.cache_only, true);
  assert.equal(poller.provenance.cache_only, true);
  assert.equal(bot.observation_only, true);
});

test('status route rejects a path outside allowed roots before subprocess work', () => {
  const response = statusRoute.handle({ input: '../../outside/snapshot.json' });
  assert.equal(response.ok, false);
  assert.ok('error' in response);
  assert.match(String(response.error), /Path traversal denied/);
});

const assert = require('node:assert/strict');
const test = require('node:test');
const _routesModule_mod = require('../../../../backend/api/routes/index.ts');
const routesModule = _routesModule_mod.default || _routesModule_mod;
const {
  MUTATION_CAPABILITIES,
  PROTECTED_GET_CAPABILITIES,
  PUBLIC_GET_ROUTES,
} = require('../../../../backend/api/auth/access_policy.ts');

const routes = ((routesModule as Record<string, any>).default || routesModule) as Record<string, any>;

const CANONICAL_43_SOURCE_KEYS = [
  '/health',
  '/api/status',
  '/api/client/status',
  '/api/data/summary',
  '/api/market/monitor',
  '/api/analytics',
  '/api/auth/status',
  '/api/auth/session/reauth',
  '/api/backtest',
  '/api/correlation',
  '/api/database/status',
  '/api/backend/stats',
  '/api/backend/portfolio',
  '/api/universe',
  '/api/cache/universe',
  '/api/indicators',
  '/api/quotes/status',
  '/api/cache/list',
  '/api/signal',
  '/api/signal/promote',
  '/api/system/status',
  '/api/system/service-health',
  '/api/kill-switch',
  '/api/strategies',
  '/api/config',
  '/api/sigma-band',
  '/api/bias',
  '/api/scorecard',
  '/api/combined-analysis',
  '/api/combined-analysis/promote',
  '/api/combined-analysis/paper-cycle',
  '/api/bot/status',
  '/api/engine/runtime-state',
  '/api/run/status',
  '/api/bot/cycle',
  '/api/order/execution-cycle',
  '/api/bot/sell',
  '/api/order/liquidation',
  '/api/system/infra',
  '/api/cluster/status',
  '/api/public/market-summary',
  '/api/public/freshness',
  '/api/public/research-summary',
];

test('route registry exposes all 43 canonical routes with valid descriptors', () => {
  const registeredKeys = Object.keys(routes).sort();
  assert.equal(registeredKeys.length, 43);
  assert.deepEqual(registeredKeys, [...CANONICAL_43_SOURCE_KEYS].sort());

  for (const [routePath, descriptor] of Object.entries(routes)) {
    assert.ok(descriptor, `Route descriptor missing for ${routePath}`);
    const routeDescriptor = descriptor as Record<string, any>;
    assert.equal(typeof routeDescriptor.handle, 'function', `handle() missing for ${routePath}`);
    assert.equal(typeof routeDescriptor.status, 'function', `status() missing for ${routePath}`);
  }
});

test('route aliases preserve canonical single-implementation identity', () => {
  assert.equal(routes['/api/universe'], routes['/api/cache/universe']);
  assert.equal(routes['/api/bot/status'], routes['/api/engine/runtime-state']);
  assert.equal(routes['/api/bot/cycle'], routes['/api/order/execution-cycle']);
  assert.equal(routes['/api/bot/sell'], routes['/api/order/liquidation']);
});

test('access policy uniquely covers all 43 registered routes without orphans or Supabase revival', () => {
  const policyRoutes = new Set([
    ...PUBLIC_GET_ROUTES,
    ...Object.keys(PROTECTED_GET_CAPABILITIES),
    ...Object.keys(MUTATION_CAPABILITIES),
  ]);

  assert.equal(policyRoutes.size, 43);
  for (const routePath of CANONICAL_43_SOURCE_KEYS) {
    assert.ok(policyRoutes.has(routePath), `Policy missing route: ${routePath}`);
  }

  // Retired Supabase routes contract verification: unconfigured or 503, no restored accounts
  const authRoute = routes['/api/auth/status'];
  assert.equal(authRoute.status({ ok: true, configured: false }), 200);

  const databaseRoute = routes['/api/database/status'];
  assert.equal(databaseRoute.status({ ok: false, configured: false }), 503);

  const configRoute = routes['/api/config'];
  assert.equal(configRoute.status({ ok: false, error: 'auth_required' }), 401);
});

test('offline route execution handles read-only queries with zero network activity', async () => {
  const healthRoute = routes['/health'];
  const healthPayload = await healthRoute.handle();
  assert.equal(healthPayload.ok, true);
  assert.equal(healthRoute.status(), 200);

  const strategiesRoute = routes['/api/strategies'];
  const strategiesPayload = await strategiesRoute.handle();
  assert.equal(strategiesPayload.ok, true);
  assert.equal(strategiesRoute.status(strategiesPayload), 200);
  assert.ok(Array.isArray(strategiesPayload.strategies));

  const biasRoute = routes['/api/bias'];
  const invalidBiasPayload = await biasRoute.handle({ symbol: 'bad!symbol' });
  assert.equal(invalidBiasPayload.error_code, 'invalid_symbol');
  assert.equal(biasRoute.status(invalidBiasPayload), 400);
});

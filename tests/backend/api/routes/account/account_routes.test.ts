const assert = require('node:assert/strict');
const test = require('node:test');
const authMod = require('../../../../../backend/api/routes/account/auth.ts');
const authRoute = authMod.default || authMod;
const configMod = require('../../../../../backend/api/routes/account/config.ts');
const configRoute = configMod.default || configMod;
const { CONFIG_DEFAULTS, isValidConfigValue } = configMod;
const databaseMod = require('../../../../../backend/api/routes/account/database.ts');
const databaseRoute = databaseMod.default || databaseMod;
const sessionReauthMod = require('../../../../../backend/api/routes/account/session_reauth.ts');
const sessionReauthRoute = sessionReauthMod.default || sessionReauthMod;

test('account status handlers reflect the unconfigured service without contacting a backend', async () => {
  assert.equal(authRoute.path, '/api/auth/status');
  assert.deepEqual(await authRoute.handle({}, { req: {} }), {
    type: 'auth_status', ok: true, authenticated: false, configured: false, user: null,
  });
  assert.equal(authRoute.status({ ok: true }), 200);
  assert.equal(authRoute.status({ ok: false, configured: true }), 401);
  assert.equal(authRoute.status({ ok: false, configured: false }), 503);

  assert.equal(databaseRoute.path, '/api/database/status');
  assert.deepEqual(await databaseRoute.handle({}, { req: {} }), {
    type: 'database_status', ok: false, configured: false, error: 'Database service not configured',
  });
  assert.equal(databaseRoute.status({ ok: true }), 200);
  assert.equal(databaseRoute.status({ ok: false, configured: true }), 401);
  assert.equal(databaseRoute.status({ ok: false, configured: false }), 503);
});

test('user config keeps the source validation assertions and rejects unauthenticated requests', async () => {
  assert.equal(configRoute.path, '/api/config');
  const reqPost = { method: 'POST' };
  const saved = await configRoute.handle({
    key: 'risk_thresholds',
    value: { max_position_pct: 0.05, max_drawdown_pct: 0.15 },
  }, { req: reqPost });
  assert.deepEqual(saved, { ok: false, error: 'auth_required' });
  assert.equal(configRoute.status(saved), 401);

  const reqGet = { method: 'GET' };
  const fetched = await configRoute.handle({}, { req: reqGet });
  assert.deepEqual(fetched, { ok: false, error: 'auth_required' });
  assert.equal(configRoute.status(fetched), 401);

  assert.equal(isValidConfigValue('risk_thresholds', { max_position_pct: 0.05, max_drawdown_pct: 0.15 }), true);
  assert.equal(isValidConfigValue('risk_thresholds', { max_position_pct: 'bad' }), false);
  assert.equal(isValidConfigValue('private_key', 'never-store-secrets-here'), false);

  assert.equal(CONFIG_DEFAULTS.dashboard_layout.default_tab, 'overview');
  assert.equal(CONFIG_DEFAULTS.risk_thresholds.max_position_pct, 0.15);
  assert.equal(CONFIG_DEFAULTS.risk_thresholds.max_drawdown_pct, 0.30);
  assert.equal(configRoute.status({ ok: false, error: 'key_required' }), 400);
  assert.equal(configRoute.status({ ok: false, error: 'invalid_config' }), 400);
  assert.equal(configRoute.status({ ok: false, error: 'unexpected' }), 500);
});

test('session reauthentication consumes the canonical session-risk decision shape', () => {
  assert.equal(sessionReauthRoute.path, '/api/auth/session/reauth');
  assert.deepEqual(sessionReauthRoute.handle(), {
    ok: false,
    type: 'session_reauthentication',
    action: 'reauth',
    risk: { level: 'elevated', reason: 'missing_session_decision', changed: false },
  });
  assert.deepEqual(sessionReauthRoute.handle({}, { req: {
    sovereignSessionRisk: {
      allowed: true,
      action: 'audit',
      risk: { level: 'none', reason: 'same_ip', changed: false },
    },
  } }), {
    ok: true,
    type: 'session_reauthentication',
    action: 'audit',
    risk: { level: 'none', reason: 'same_ip', changed: false },
  });
  assert.equal(sessionReauthRoute.status({ ok: true }), 200);
  assert.equal(sessionReauthRoute.status({ ok: false }), 401);
});

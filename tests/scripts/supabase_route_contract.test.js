const test = require('node:test');
const assert = require('node:assert/strict');

test('supabase auth and database routes follow the expected contract', async (t) => {
  const service = await import('../../backend/api/services/supabase_client.ts');
  const authRouteMod = await import('../../backend/api/routes/account/auth.ts');
  const dbRouteMod = await import('../../backend/api/routes/account/database.ts');
  const authRoute = authRouteMod.default?.default ?? authRouteMod.default ?? authRouteMod;
  const dbRoute = dbRouteMod.default?.default ?? dbRouteMod.default ?? dbRouteMod;

  t.after(() => {
    service.setAuthStatusForTest(null);
  });

  assert.equal(service.isConfigured(), false);
  assert.equal(service.getClient(), null);
  assert.equal(authRoute.path, '/api/auth/status');
  assert.equal(dbRoute.path, '/api/database/status');

  const noAuth = await authRoute.handle({}, { req: { headers: {} } });
  assert.equal(noAuth.ok, true);
  assert.equal(noAuth.authenticated, false);
  assert.equal(noAuth.configured, false);
  assert.equal(authRoute.status(noAuth), 200);

  service.setAuthStatusForTest(async (req) => {
    const authHeader = String(req?.headers?.authorization || '');
    if (authHeader === 'Bearer good-token') {
      return {
        type: 'auth_status',
        ok: true,
        authenticated: true,
        configured: true,
        user: { id: 'user-123', email: 'a@example.com', role: 'authenticated' },
      };
    }
    return {
      type: 'auth_status',
      ok: false,
      authenticated: false,
      configured: true,
      user: null,
    };
  });

  const goodAuth = await authRoute.handle({}, { req: { headers: { authorization: 'Bearer good-token' } } });
  assert.equal(goodAuth.ok, true);
  assert.equal(goodAuth.authenticated, true);
  assert.equal(goodAuth.user.email, 'a@example.com');
  assert.equal(authRoute.status(goodAuth), 200);

  const badAuth = await authRoute.handle({}, { req: { headers: { authorization: 'Bearer bad-token' } } });
  assert.equal(badAuth.ok, false);
  assert.equal(badAuth.configured, true);
  assert.equal(authRoute.status(badAuth), 401);

  const dbNoAuth = await dbRoute.handle({}, { req: { headers: {} } });
  assert.equal(dbNoAuth.ok, false);
  assert.equal(dbNoAuth.configured, false);
  assert.equal(dbRoute.status(dbNoAuth), 503);

  assert.equal(dbRoute.status({ ok: false, configured: true }), 401);
  assert.equal(dbRoute.status({ ok: true, configured: true }), 200);
});

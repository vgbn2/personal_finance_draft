import assert from 'node:assert/strict';
import test from 'node:test';
import { server } from '../../backend/api/app.ts';

test('server-apis: real HTTP server starts and responds to core health, preflight, and auth gates', async () => {
  assert.equal(server.listening, false, 'Import must not bind a listener');

  await new Promise<void>((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => resolve());
    server.once('error', reject);
  });

  const addr = server.address();
  assert.ok(typeof addr === 'object' && addr !== null);
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Health endpoint returns 200 with service descriptor
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json() as { ok: boolean; service: string };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.service, 'sovereign-web');

    // 2. Invalid credentials reject with 401 authentication_required
    const invalidTokenRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Authorization: 'Bearer invalid-test-token' },
    });
    assert.equal(invalidTokenRes.status, 401);
    const invalidTokenJson = await invalidTokenRes.json() as { ok: boolean; error: string };
    assert.equal(invalidTokenJson.ok, false);
    assert.equal(invalidTokenJson.error, 'authentication_required');

    // 3. Untrusted CORS origin is rejected with 403
    const forbiddenOrigin = await fetch(`${baseUrl}/health`, {
      headers: { Origin: 'https://malicious-origin.invalid' },
    });
    assert.equal(forbiddenOrigin.status, 403);

    // 4. OPTIONS preflight responds with 204 and security headers
    const preflight = await fetch(`${baseUrl}/api/status`, {
      method: 'OPTIONS',
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(preflight.headers.get('x-frame-options'), 'DENY');
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
});

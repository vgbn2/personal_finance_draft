import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  MUTATION_CAPABILITIES,
  PROTECTED_GET_CAPABILITIES,
} from '../../../backend/api/auth/access_policy.ts';

test('real API starts on loopback and rejects unauthenticated operations', {
  timeout: 20_000,
}, async () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const app = new URL('../../../backend/api/app.ts', import.meta.url).href;
  const child = spawn(process.execPath, [
    '--permission',
    `--allow-fs-read=${root}backend`,
    `--allow-fs-read=${root}frontend`,
    `--allow-fs-read=${root}configs`,
    `--allow-fs-read=${root}package.json`,
    '--input-type=module',
    '--eval',
    `import assert from 'node:assert/strict';
     import { server } from ${JSON.stringify(app)};
     assert.equal(server.listening, false, 'Import must not bind a listener');
     server.listen(0, '127.0.0.1', () => {
       console.log('TEST_ADDRESS=' + JSON.stringify(server.address()));
     });`,
  ], {
    cwd: root,
    env: {
      PATH: process.env.PATH || '',
      HOME: '/tmp/opencode',
      TMPDIR: '/tmp/opencode',
      SOVEREIGN_SKIP_DOTENV: '1',
      SOVEREIGN_ALLOW_LOCAL_GUEST: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  let output = '';
  let errors = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    errors += chunk;
  });
  try {
    const address = await new Promise<{ address: string; port: number }>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`API startup timeout: ${output}\n${errors}`));
      }, 10_000);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        output += chunk;
        const match = output.match(/^TEST_ADDRESS=(.+)$/m);
        if (!match) return;
        clearTimeout(timer);
        resolve(JSON.parse(match[1]!));
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        reject(new Error(`API exited ${code}/${signal}: ${errors}`));
      });
    });
    assert.equal(address.address, '127.0.0.1');
    const base = `http://127.0.0.1:${address.port}`;
    const health = await fetch(`${base}/health`, {
      signal: AbortSignal.timeout(3_000),
    });
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), {
      ok: true,
      service: 'sovereign-web',
    });
    const forbiddenOrigin = await fetch(`${base}/health`, {
      headers: { Origin: 'https://untrusted.invalid' },
      signal: AbortSignal.timeout(3_000),
    });
    assert.equal(forbiddenOrigin.status, 403);
    const preflight = await fetch(`${base}/api/status`, {
      method: 'OPTIONS',
      signal: AbortSignal.timeout(3_000),
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(preflight.headers.get('x-frame-options'), 'DENY');
    for (const [method, route] of [
      ...Object.keys(PROTECTED_GET_CAPABILITIES).map((route) => ['GET', route]),
      ...Object.keys(MUTATION_CAPABILITIES).map((route) => ['POST', route]),
      ['GET', '/api/status'],
      ['GET', '/api/scorecard?refresh=true'],
      ['POST', '/api/order/execution-cycle'],
      ['POST', '/api/order/liquidation'],
    ] as const) {
      const response = await fetch(`${base}${route}`, {
        method,
        signal: AbortSignal.timeout(3_000),
      });
      assert.equal(response.status, 401, `${method} ${route}`);
      const payload = await response.json() as { ok: boolean; error: string };
      assert.equal(payload.ok, false);
      assert.equal(payload.error, 'authentication_required');
    }
    const invalidToken = await fetch(`${base}/api/status`, {
      headers: {
        Authorization: 'Bearer invalid-test-token',
      },
      signal: AbortSignal.timeout(3_000),
    });
    assert.equal(invalidToken.status, 401);
    const rejected = await invalidToken.json() as { error: string };
    assert.equal(rejected.error, 'authentication_required');
    assert.doesNotMatch(errors, /CRITICAL:|Unhandled Rejection|Uncaught Exception/);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
    }
    await exited;
  }
});

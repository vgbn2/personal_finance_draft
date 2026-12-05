import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const IMAGE = process.env.CONTAINER_IMAGE || 'finance-refactor:local';

test('Container executes native indicator CLI via main.ts under read-only root without network', () => {
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      IMAGE,
      'sma',
      '3',
      '1',
      '2',
      '3',
      '4',
      '5',
    ],
    {
      encoding: 'utf8',
      timeout: 30_000,
    },
  );

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout.trim()), [null, null, 2, 3, 4]);
});

test('Container executes native indicator binary directly via entrypoint under read-only root', () => {
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--entrypoint',
      'finance-indicators',
      IMAGE,
      'ema',
      '3',
      '1',
      '2',
      '3',
      '4',
      '5',
    ],
    {
      encoding: 'utf8',
      timeout: 30_000,
    },
  );

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout.trim()), [null, null, 2, 3, 4]);
});

test('Container executes native sovereign_wealth binary --help under read-only root', () => {
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--entrypoint',
      'sovereign_wealth',
      IMAGE,
      '--help',
    ],
    {
      encoding: 'utf8',
      timeout: 30_000,
    },
  );

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Sovereign C\+\+ Core/);
});

test('Container executes native sovereign_wealth status probe with isolated tmp fixture', () => {
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--entrypoint',
      'sh',
      IMAGE,
      '-c',
      'echo "{}" > /tmp/snap.json && sovereign_wealth status --snapshot /tmp/snap.json --quality /tmp/snap.json --json',
    ],
    {
      encoding: 'utf8',
      timeout: 30_000,
    },
  );

  assert.equal(result.status, 0, result.stderr);
  const status = JSON.parse(result.stdout.trim()) as {
    type: string;
    engine: string;
    ok: boolean;
    snapshot: { exists: boolean };
  };
  assert.equal(status.type, 'backend_status');
  assert.equal(status.engine, 'sovereign_cpp_core');
  assert.equal(status.ok, true);
  assert.equal(status.snapshot.exists, true);
});

test('Container runs scorecard recorded fixture under read-only root without network', () => {
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      IMAGE,
      'scorecard',
      '--schema',
      '3',
      '--fixture',
      'all-recorded',
      '--json',
    ],
    {
      encoding: 'utf8',
      timeout: 30_000,
    },
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout.trim()) as {
    ok: boolean;
    schema_version: number;
    fixture_id: string;
    counts: {
      rows: number;
      degraded: number;
      eligible: number;
      excluded: number;
    };
  };
  assert.equal(payload.ok, true);
  assert.equal(payload.schema_version, 3);
  assert.equal(payload.fixture_id, 'all-recorded');
  assert.equal(payload.counts.rows, 7);
});

test('Container runs as non-root user (node, UID 1000)', () => {
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '--entrypoint',
      'id',
      IMAGE,
      '-u',
    ],
    {
      encoding: 'utf8',
      timeout: 30_000,
    },
  );

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '1000');
});

test('Container executes ephemeral loopback API health and anonymous denial probe under read-only root without network', () => {
  const probeScript = `
import assert from 'node:assert/strict';
import { server } from './backend/api/app.ts';

const timer = setTimeout(() => {
  console.error('Probe timed out after 10s');
  server.close();
  process.exit(1);
}, 10_000);
timer.unref();

server.listen(0, '127.0.0.1', async () => {
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object' && addr.port > 0, 'Must obtain ephemeral port');
    const base = 'http://127.0.0.1:' + addr.port;

    const health = await fetch(base + '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), {
      ok: true,
      service: 'sovereign-web',
    });

    for (const [method, route] of [
      ['GET', '/api/status'],
      ['GET', '/api/scorecard?refresh=true'],
      ['POST', '/api/order/execution-cycle'],
      ['POST', '/api/order/liquidation'],
    ]) {
      const res = await fetch(base + route, { method });
      assert.equal(res.status, 401, method + ' ' + route);
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.equal(body.error, 'authentication_required');
    }
    console.log('EPHEMERAL_PROBE_SUCCESS');
  } catch (error) {
    console.error('PROBE_FAILURE', error);
    process.exit(1);
  } finally {
    server.close();
  }
});
`;

  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/tmp',
      '-e',
      'SOVEREIGN_ALLOW_LOCAL_GUEST=false',
      '--entrypoint',
      'node',
      IMAGE,
      '--input-type=module',
      '--eval',
      probeScript,
    ],
    {
      encoding: 'utf8',
      timeout: 30_000,
    },
  );

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /EPHEMERAL_PROBE_SUCCESS/);
});

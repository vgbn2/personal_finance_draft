'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  main,
  parseHostHealthOptions,
  runHostHealthLoop,
} = require('../../../backend/scripts/ops/host_health');
const {
  readServiceHeartbeat,
  writeServiceHeartbeat,
} = require('../../../shared/lib/runtime/service_heartbeat');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'host-health-heartbeat-'));
}

test('host-health watch mode continues across degraded and healthy cycles', async () => {
  const results = [
    { ok: false, checks: { disk: { reason: 'disk_space_low' } } },
    { ok: true, checks: {} },
  ];
  const heartbeats = [];
  const waits = [];
  const output = [];
  const result = await runHostHealthLoop({
    watch: true,
    intervalSecs: 10,
    probeOptions: {},
    probeHost: () => results.shift(),
    writeHeartbeat: (service, patch) => heartbeats.push({ service, patch }),
    sleep: async (milliseconds) => waits.push(milliseconds),
    output: (payload) => output.push(payload),
    nowMs: () => Date.parse('2026-07-29T00:00:00.000Z'),
    maxCycles: 2,
  });

  assert.equal(result.exitCode, 0);
  assert.equal(result.cycles, 2);
  assert.deepEqual(waits, [10000]);
  assert.equal(heartbeats[0].patch.state, 'degraded');
  assert.equal(heartbeats[0].patch.error_code, 'storage_unavailable');
  assert.equal(heartbeats[1].patch.state, 'healthy');
  assert.equal(heartbeats[1].patch.error_code, null);
  assert.equal(output.length, 2);
});

test('host-health watch mode sanitizes probe exceptions and keeps running', async () => {
  let calls = 0;
  const heartbeats = [];
  const result = await runHostHealthLoop({
    watch: true,
    intervalSecs: 10,
    probeOptions: {},
    probeHost: () => {
      calls += 1;
      if (calls === 1) throw new Error('401 bearer token=secret-value');
      return { ok: true, checks: {} };
    },
    writeHeartbeat: (service, patch) => heartbeats.push({ service, patch }),
    sleep: async () => {},
    maxCycles: 2,
  });

  assert.equal(result.exitCode, 0);
  assert.equal(heartbeats[0].patch.error_code, 'authentication_failed');
  assert.doesNotMatch(JSON.stringify(heartbeats), /secret-value|bearer/i);
  assert.equal(heartbeats[1].patch.state, 'healthy');
});

test('host-health one-shot compatibility returns nonzero for degraded state', async () => {
  const result = await runHostHealthLoop({
    watch: false,
    intervalSecs: 300,
    probeOptions: {},
    probeHost: () => ({ ok: false, checks: { canonical_data: { reason: 'stale' } } }),
    writeHeartbeat: () => {},
    output: () => {},
  });

  assert.equal(result.cycles, 1);
  assert.equal(result.exitCode, 1);
});

test('host-health loop preserves unknown resource status when policy is unset', async () => {
  const heartbeats = [];
  const outputs = [];
  const result = await runHostHealthLoop({
    watch: false,
    intervalSecs: 300,
    probeOptions: {},
    probeHost: () => ({
      ok: false,
      state: 'unknown',
      checks: { resource_pressure: { ok: null, status: 'unknown', reason: 'resource_policy_unset' } },
      resources: { state: 'observed', policy: { state: 'unset' } },
    }),
    writeHeartbeat: (service, patch) => heartbeats.push({ service, patch }),
    output: (payload) => outputs.push(payload),
  });

  assert.equal(result.exitCode, 0);
  assert.equal(heartbeats[0].patch.state, 'unavailable');
  assert.equal(heartbeats[0].patch.error_code, null);
  assert.equal(outputs[0].resources.policy.state, 'unset');
});

test('unknown health round-trips through the real heartbeat writer and reader', async () => {
  const directory = tempDir();
  try {
    const nowMs = Date.parse('2026-11-30T08:00:00Z');
    const cliExit = await main([], {
      nowMs: () => nowMs,
      probeHost: () => ({
        ok: false,
        state: 'unknown',
        checks: { resource_pressure: { ok: null, status: 'unknown', reason: 'resource_policy_unset' } },
      }),
      writeHeartbeat: (service, patch) => writeServiceHeartbeat(service, patch, { directory, nowMs }),
      output: () => {},
    });
    const persisted = JSON.parse(fs.readFileSync(path.join(directory, 'host_health.json'), 'utf8'));
    const readBack = readServiceHeartbeat('host_health', { directory, nowMs });
    assert.equal(cliExit, 0);
    assert.equal(persisted.state, 'unavailable');
    assert.equal(persisted.details, 'resource_policy_unset');
    assert.equal(persisted.success_count, 0);
    assert.equal(readBack.state, 'unavailable');
    assert.equal(readBack.details, 'resource_policy_unset');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('actual CLI main returns nonzero for a real degraded health failure', async () => {
  const directory = tempDir();
  try {
    const nowMs = Date.parse('2026-11-30T08:00:00Z');
    const cliExit = await main([], {
      nowMs: () => nowMs,
      probeHost: () => ({
        ok: false,
        state: 'degraded',
        checks: { disk: { ok: false, reason: 'disk_space_low' } },
      }),
      writeHeartbeat: (service, patch) => writeServiceHeartbeat(service, patch, { directory, nowMs }),
      output: () => {},
    });
    const persisted = readServiceHeartbeat('host_health', { directory, nowMs });
    assert.equal(cliExit, 1);
    assert.equal(persisted.state, 'degraded');
    assert.equal(persisted.error_code, 'storage_unavailable');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('actual CLI process exits zero for unknown and nonzero for degraded', () => {
  const directory = tempDir();
  try {
    const cliModule = path.resolve(__dirname, '../../../backend/scripts/ops/host_health.js');
    const heartbeatModule = path.resolve(__dirname, '../../../shared/lib/runtime/service_heartbeat.js');
    const script = `
      const { main } = require(${JSON.stringify(cliModule)});
      const { writeServiceHeartbeat } = require(${JSON.stringify(heartbeatModule)});
      const state = %STATE%;
      const directory = %DIRECTORY%;
      const nowMs = Date.parse('2026-11-30T08:00:00Z');
      main([], {
        nowMs: () => nowMs,
        probeHost: () => state === 'unknown'
          ? { ok: false, state: 'unknown', checks: { resource_pressure: { ok: null, status: 'unknown', reason: 'resource_policy_unset' } } }
          : { ok: false, state: 'degraded', checks: { disk: { ok: false, reason: 'disk_space_low' } } },
        writeHeartbeat: (service, patch) => writeServiceHeartbeat(service, patch, { directory, nowMs }),
        output: () => {},
      }).then((code) => { process.exitCode = code; });
    `;
    for (const [state, expected] of [['unknown', 0], ['degraded', 1]]) {
      const childScript = script
        .replace('%STATE%', JSON.stringify(state))
        .replace('%DIRECTORY%', JSON.stringify(directory));
      const result = spawnSync(process.execPath, ['-e', childScript], {
        cwd: path.resolve(__dirname, '../../..'),
        env: process.env,
        encoding: 'utf8',
      });
      assert.equal(result.status, expected, result.stderr);
    }
    assert.equal(readServiceHeartbeat('host_health', {
      directory,
      nowMs: Date.parse('2026-11-30T08:00:00Z'),
    }).state, 'degraded');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('host-health options reject an invalid watch interval before probing', () => {
  assert.throws(
    () => parseHostHealthOptions(['--watch', '--interval-secs', '0'], {}),
    /positive number/,
  );
});

test('host-health watch mode publishes stopped when its wait is interrupted', async () => {
  const controller = new AbortController();
  const heartbeats = [];
  const result = await runHostHealthLoop({
    watch: true,
    intervalSecs: 300,
    probeOptions: {},
    probeHost: () => ({ ok: true, checks: {} }),
    writeHeartbeat: (service, patch) => heartbeats.push({ service, patch }),
    sleep: async (milliseconds, signal) => {
      assert.equal(milliseconds, 300000);
      controller.abort();
      return !signal.aborted;
    },
    signal: controller.signal,
    output: () => {},
  });

  assert.equal(result.cycles, 1);
  assert.equal(heartbeats.at(-1).patch.state, 'stopped');
  assert.equal(heartbeats.at(-1).patch.attempted, false);
});

'use strict';

const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { once } = require('node:events');
const {
  policyFingerprint,
  resolveRuntimePolicy,
} = require('../../../../shared/lib/settings/runtime_policy');
const { canLiveExecute } = require('../../../../shared/lib/brokers/capabilities');

const POISONED_LIVE_ENV = {
  LIVE_TRADING: 'true',
  SOVEREIGN_EXECUTION_AUTHORIZED: 'true',
};

for (const profile of ['private-paper', 'cloud-compute', 'test']) {
  test(`${profile} remains non-executing under poisoned live inputs`, () => {
    const policy = resolveRuntimePolicy({
      env: { ...POISONED_LIVE_ENV, SOVEREIGN_RUNTIME_MODE: profile },
      args: ['--live'],
      broker: 'polymarket',
      brokerLiveSupported: true,
      killSwitchActive: false,
      nativeRiskRequired: true,
      nativeRiskAvailable: true,
      now: '2026-07-24T00:00:00.000Z',
    });

    assert.equal(policy.can_execute, false);
    assert.equal(policy.paper, true);
    assert.equal(policy.research_only, true);
    assert.equal(policy.effective_profile, 'private-paper');
    assert.match(policy.blocking_reasons.join(','), /permanently_non_executing/);
  });
}

test('local-private requires explicit live intent and authorization', () => {
  const environmentOnly = resolveRuntimePolicy({
    env: { ...POISONED_LIVE_ENV, SOVEREIGN_RUNTIME_MODE: 'local-private' },
    args: [],
  });
  assert.equal(environmentOnly.can_execute, false);
  assert.ok(environmentOnly.blocking_reasons.includes('explicit_live_flag_required'));

  const authorized = resolveRuntimePolicy({
    env: { ...POISONED_LIVE_ENV, SOVEREIGN_RUNTIME_MODE: 'local-private' },
    args: ['--live'],
  });
  assert.equal(authorized.can_execute, true);
  assert.equal(authorized.paper, false);
  assert.equal(authorized.research_only, false);
});

test('unknown runtime profiles fail closed', () => {
  const policy = resolveRuntimePolicy({
    env: { ...POISONED_LIVE_ENV, SOVEREIGN_RUNTIME_MODE: 'future-unsafe-mode' },
    args: ['--live'],
  });
  assert.equal(policy.can_execute, false);
  assert.equal(policy.paper, true);
  assert.ok(policy.blocking_reasons.includes('unsupported_runtime_profile:future-unsafe-mode'));
});

test('kill switch, native risk, feature, and broker gates fail closed', () => {
  const policy = resolveRuntimePolicy({
    env: { ...POISONED_LIVE_ENV, SOVEREIGN_RUNTIME_MODE: 'private-runner' },
    args: ['--live'],
    broker: 'polymarket',
    brokerLiveSupported: false,
    killSwitchActive: true,
    nativeRiskRequired: true,
    nativeRiskAvailable: false,
    featureGates: { polymarket: false },
  });

  assert.equal(policy.can_execute, false);
  assert.deepEqual(policy.blocking_reasons.slice(0, 4), [
    'kill_switch_active',
    'native_risk_unavailable',
    'broker_polymarket_live_unsupported',
    'feature_gates_disabled:polymarket',
  ]);
});

test('policy fingerprint is stable across timestamps and key order', () => {
  const first = resolveRuntimePolicy({
    env: { ...POISONED_LIVE_ENV, SOVEREIGN_RUNTIME_MODE: 'private-paper' },
    args: ['--live'],
    featureGates: { polymarket: true, bot_autopilot: false },
    now: '2026-07-24T00:00:00.000Z',
  });
  const second = resolveRuntimePolicy({
    env: { ...POISONED_LIVE_ENV, SOVEREIGN_RUNTIME_MODE: 'private-paper' },
    args: ['--live'],
    featureGates: { bot_autopilot: false, polymarket: true },
    now: '2027-01-01T00:00:00.000Z',
  });

  assert.equal(first.policy_fingerprint, second.policy_fingerprint);
  assert.equal(policyFingerprint(first), first.policy_fingerprint);
});

test('broker capability gate delegates permanent profile denial to the policy', () => {
  const gate = canLiveExecute('polymarket', {
    env: { ...POISONED_LIVE_ENV, SOVEREIGN_RUNTIME_MODE: 'private-paper' },
  });

  assert.equal(gate.ok, false);
  assert.equal(gate.policy.can_execute, false);
  assert.equal(gate.policy.research_only, true);
  assert.match(gate.reason, /private-paper/);
});

test('compiled gateway routes simulation, provider-paper, and denied live requests safely', async (t) => {
  const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
  const cycle = fs.readFileSync(path.join(repoRoot, 'backend', 'execution', 'src', 'cycle.ts'), 'utf8');
  const cli = path.join(repoRoot, 'backend', 'execution', 'dist', 'index.js');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-policy-cli-'));
  const traceFile = path.join(tempDir, 'credential-resolution.log');
  const preload = path.join(tempDir, 'trace-alpaca-resolution.cjs');
  fs.writeFileSync(preload, `
    const fs = require('node:fs');
    const Module = require('node:module');
    const load = Module._load;
    const traceFile = ${JSON.stringify(traceFile)};
    Module._load = function (request, parent, isMain) {
      const loaded = load.call(this, request, parent, isMain);
      if (!request.includes('alpaca_env')) return loaded;
      return {
        ...loaded,
        resolveAlpacaSettings(...args) {
          fs.appendFileSync(traceFile, 'resolved\\n');
          return loaded.resolveAlpacaSettings(...args);
        },
      };
    };
  `);

  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'paper-fixture-account', cash: '10000', equity: '10000', buying_power: '10000' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const runCli = (args, env = {}) => new Promise((resolve, reject) => {
    const child = cp.spawn(process.execPath, [
      '--require', preload,
      cli,
      ...args,
    ], {
      cwd: repoRoot,
      env: {
        ...process.env,
        SOVEREIGN_NONINTERACTIVE: 'true',
        ...env,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (status) => resolve({ status, stdout, stderr }));
  });

  const simulation = await runCli(['buy', 'SPY', '1', 'limit', '100', '--json'], {
    SOVEREIGN_ENVIRONMENT_SURFACE: 'gateway_public',
    SOVEREIGN_RUNTIME_MODE: 'private-paper',
  });
  assert.equal(simulation.status, 0, simulation.stderr);
  assert.match(simulation.stdout, /\[DRY-RUN\]/);
  assert.doesNotMatch(simulation.stdout, /ALPACA-SDK/);
  assert.equal(fs.existsSync(traceFile), false, 'simulation must not resolve Alpaca credentials');
  assert.deepEqual(requests, [], 'simulation must not send broker traffic');

  const providerPaper = await runCli(['balance', '--paper-provider', '--json'], {
    SOVEREIGN_ENVIRONMENT_SURFACE: 'gateway_account',
    SOVEREIGN_RUNTIME_MODE: 'private-paper',
    ALPACA_PAPER_API_KEY: 'test-paper-key',
    ALPACA_PAPER_SECRET_KEY: 'test-paper-secret',
    ALPACA_PAPER_BASE_URL: `http://127.0.0.1:${server.address().port}`,
  });
  assert.equal(providerPaper.status, 0, providerPaper.stderr);
  assert.match(providerPaper.stdout, /"USD":10000/);
  assert.ok(fs.readFileSync(traceFile, 'utf8').includes('resolved'));
  assert.deepEqual(requests, [{ method: 'GET', url: '/v2/account' }]);

  fs.rmSync(traceFile, { force: true });
  requests.length = 0;
  const deniedLive = await runCli(['buy', 'SPY', '1', 'limit', '100', '--live', '--json'], {
    SOVEREIGN_ENVIRONMENT_SURFACE: 'gateway_public',
    SOVEREIGN_RUNTIME_MODE: 'private-paper',
    LIVE_TRADING: 'true',
    SOVEREIGN_EXECUTION_AUTHORIZED: 'true',
    ALPACA_API_KEY: 'must-not-initialize',
    ALPACA_SECRET_KEY: 'must-not-initialize',
    ALPACA_BASE_URL: `http://127.0.0.1:${server.address().port}`,
  });
  assert.notEqual(deniedLive.status, 0);
  assert.match(deniedLive.stdout, /Unauthorized: live execution requires elevated permissions/);
  assert.equal(fs.existsSync(traceFile), false, 'denied live request must not resolve Alpaca credentials');
  assert.deepEqual(requests, [], 'denied live request must not send broker traffic');

  assert.match(cycle, /if \(live && hasL2\) \{[\s\S]*createClobClient\(\{ withCreds: true \}\)/);
  assert.doesNotMatch(cycle, /if \(hasL2\) \{[\s\S]{0,120}createClobClient\(\{ withCreds: true \}\)/);
});

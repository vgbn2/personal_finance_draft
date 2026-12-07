const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  backendAvailable,
  buildTradeGatewayLaunch,
  classifyGatewayEnvironmentSurface,
  classifyMcpCliCapability,
  executeSovereignCommand,
  resolveEngineExecution,
  runBackendCommand,
  runGatewayCommand,
  spawnResultHasFatalError,
  stripFlagValue,
} = require('../../../../backend/services/runtime/backend_bridge.ts');

test('public source classifications cover gateway and MCP capability branches', () => {
  const gatewayCases: Array<[string[], string]> = [
    [['--help'], 'gateway_public'], [['positions'], 'gateway_account'], [['balance'], 'gateway_public'],
    [['balance', '--live'], 'gateway_account'], [['buy'], 'execution'], [['polymarket', 'markets'], 'gateway_public'],
    [['polymarket', 'portfolio'], 'gateway_account'], [['polymarket', 'derive-creds'], 'execution'],
  ];
  for (const [args, expected] of gatewayCases) assert.equal(classifyGatewayEnvironmentSurface(args), expected);
  assert.throws(() => classifyGatewayEnvironmentSurface(['unknown']), { code: 'environment_surface_unclassified' });
  assert.deepEqual([
    classifyMcpCliCapability(['status']),
    classifyMcpCliCapability(['auto-trade']),
    classifyMcpCliCapability(['trade', 'balance', '--live']),
    classifyMcpCliCapability(['polymarket', 'buy', 'token', '1']),
    classifyMcpCliCapability(['polymarket', 'buy', 'token', '1', '--live']),
  ], ['cached_read', 'execution', 'account_read', 'cached_read', 'execution']);
});

test('PIN stripping and capability environment projection preserve source rules', () => {
  assert.deepEqual(stripFlagValue(['sell', '--pin', 'secret', '--live', '--pin', 'second'], '--pin'), ['sell', '--live']);
  const parent = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    FRED_API_KEY: 'provider-only',
    POLYMARKET_PRIVATE_KEY: 'account-only',
    SOVEREIGN_TRADE_PIN: 'must-not-project',
    SOVEREIGN_EXECUTION_AUTHORIZED: 'false',
    UNCLASSIFIED_SENTINEL: 'must-not-project',
  };
  const before = { ...parent };
  const publicLaunch = buildTradeGatewayLaunch(['polymarket', 'markets', '--pin', 'argv-secret'], { environment: parent });
  const accountLaunch = buildTradeGatewayLaunch(['polymarket', 'portfolio'], { environment: parent });
  const executionLaunch = buildTradeGatewayLaunch(['buy', '--pin', 'argv-secret'], {
    environment: parent,
    env: { SOVEREIGN_EXECUTION_AUTHORIZED: 'true' },
  });
  assert.equal(publicLaunch.surface, 'gateway_public');
  assert.ok(!publicLaunch.args.includes('argv-secret'));
  assert.equal(publicLaunch.env.POLYMARKET_PRIVATE_KEY, undefined);
  assert.equal(accountLaunch.env.POLYMARKET_PRIVATE_KEY, 'account-only');
  assert.equal(accountLaunch.env.SOVEREIGN_EXECUTION_AUTHORIZED, undefined);
  assert.equal(executionLaunch.surface, 'execution');
  assert.equal(executionLaunch.env.SOVEREIGN_EXECUTION_AUTHORIZED, 'true');
  assert.equal(executionLaunch.env.SOVEREIGN_TRADE_PIN, undefined);
  assert.equal(executionLaunch.env.UNCLASSIFIED_SENTINEL, undefined);
  assert.equal(executionLaunch.env.SOVEREIGN_SKIP_DOTENV, '1');
  assert.equal(executionLaunch.env.SOVEREIGN_SKIP_LOCAL_ENV, '1');
  assert.equal(Object.isFrozen(executionLaunch.env), true);
  assert.deepEqual(parent, before);
});

test('real child execution extracts JSON, retains non-JSON diagnostics, and reports exit state', () => {
  const script = "process.stdout.write('startup note\\n{\\\"ok\\\":true,\\\"value\\\":7}\\n'); process.stderr.write('child warning\\n');";
  const parsed = executeSovereignCommand(process.execPath, ['-e', script]);
  assert.deepEqual(parsed, { ok: true, value: 7, exit_code: 0 });
  const text = executeSovereignCommand(process.execPath, ['-e', "process.stdout.write('plain output'); process.exitCode=4;"], { json: false });
  assert.equal(text.ok, false);
  assert.equal(text.raw, 'plain output');
  assert.equal(text.exit_code, 4);
  const invalid = executeSovereignCommand(process.execPath, ['-e', "process.stdout.write('x'.repeat(600));"]);
  assert.equal(invalid.error, 'Non-JSON output');
  assert.equal((invalid.raw as string).length, 500);
});

test('actual temporary child receives only replacement environment when requested', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-backend-bridge-'));
  try {
    const probePath = path.join(root, 'probe.js');
    fs.writeFileSync(probePath, "process.stdout.write(JSON.stringify({ marker: process.env.BRIDGE_MARKER, inherited: process.env.PATH }));");
    const result = executeSovereignCommand(process.execPath, [probePath], {
      replaceEnv: true,
      env: { BRIDGE_MARKER: 'isolated' },
    });
    assert.equal(result.marker, 'isolated');
    assert.equal(result.inherited, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('spawn fatality, fail-closed native resolution, and disabled backend result match public contracts', () => {
  const error = new Error('spawn failure');
  assert.equal(spawnResultHasFatalError({ error, status: 0 }), false);
  assert.equal(spawnResultHasFatalError({ error, status: null }), true);
  const previousDisable = process.env.SOVEREIGN_DISABLE_CPP;
  process.env.SOVEREIGN_DISABLE_CPP = '1';
  try {
    assert.equal(backendAvailable({ allowAutoBuild: false }), false);
    // Fail-closed C++ contract check when SOVEREIGN_DISABLE_CPP is enabled.
    // Asserts resolveEngineExecution throws NATIVE_CPP_UNAVAILABLE and runBackendCommand returns the exact disabled error payload.
    // Without fail-closed enforcement, missing or disabled C++ binaries would silently degrade into divergent JS math paths.
    assert.throws(
      () => resolveEngineExecution('test', { silent: true }),
      { code: 'NATIVE_CPP_UNAVAILABLE', message: /disabled via SOVEREIGN_DISABLE_CPP.*fail-closed/ },
    );
    assert.deepEqual(runBackendCommand(['status']), {
      available: false,
      ok: false,
      error: 'Native C++ core engine disabled via SOVEREIGN_DISABLE_CPP (fail-closed)',
    });
  } finally {
    if (previousDisable === undefined) delete process.env.SOVEREIGN_DISABLE_CPP;
    else process.env.SOVEREIGN_DISABLE_CPP = previousDisable;
  }
  assert.equal(typeof runGatewayCommand, 'function');
});

test('paper-provider balance and polymarket paper-run preserve only scoped non-live environment keys', () => {
  assert.equal(classifyGatewayEnvironmentSurface(['balance', '--paper-provider']), 'gateway_account');
  assert.equal(classifyMcpCliCapability(['trade', 'balance', '--paper-provider']), 'account_read');

  const balanceLaunch = buildTradeGatewayLaunch(['balance', '--paper-provider', '--json'], {
    environment: {
      ALPACA_PAPER_API_KEY: 'paper-key-123',
      ALPACA_PAPER_SECRET_KEY: 'paper-secret-456',
      ALPACA_LIVE_API_KEY: 'live-key-999',
      ALPACA_LIVE_SECRET_KEY: 'live-secret-999',
    },
  });
  assert.equal(balanceLaunch.env.ALPACA_PAPER_API_KEY, 'paper-key-123');
  assert.equal(balanceLaunch.env.ALPACA_PAPER_SECRET_KEY, 'paper-secret-456');
  assert.equal(balanceLaunch.env.ALPACA_LIVE_API_KEY, undefined);
  assert.equal(balanceLaunch.env.ALPACA_LIVE_SECRET_KEY, undefined);

  const polymarketPaperLaunch = buildTradeGatewayLaunch(['polymarket', 'paper-run'], {
    environment: {
      SOVEREIGN_POLYMARKET_PAPER_DIR: '/tmp/poly-paper-test',
      POLYMARKET_PRIVATE_KEY: 'poly-live-key',
    },
  });
  assert.equal(polymarketPaperLaunch.env.SOVEREIGN_POLYMARKET_PAPER_DIR, '/tmp/poly-paper-test');
  assert.equal(polymarketPaperLaunch.env.POLYMARKET_PRIVATE_KEY, undefined);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const { ExecutionGateway, SimulationAdapter } = require(path.join(REPO_ROOT, 'backend/execution/src/index.ts'));
const { DEFAULT_STORAGE_DIR, runPolymarketPaperRun } = require(path.join(REPO_ROOT, 'backend/execution/src/polymarket/paper.ts'));
const tradeModule = require(path.join(REPO_ROOT, 'frontend/cli/commands/trade/trade.ts'));
const { authorizePolymarketLive } = require(path.join(REPO_ROOT, 'frontend/cli/commands/trade/trade_polymarket.ts'));
const strategyModule = require(path.join(REPO_ROOT, 'frontend/cli/commands/strategies/strategy.ts'));
const { runAlpacaPaperLoop, runMt5BotLoop, runPaperBotLoop } = require(path.join(REPO_ROOT, 'frontend/cli/commands/runner/run.ts'));
const { pageText, isRichTerminal } = require(path.join(REPO_ROOT, 'frontend/cli/lib/utils.ts'));

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

test('fetchBalance and strategy automation forward --paper-provider equity and preserve zero signal_threshold', async () => {
  // 1. What: --paper-provider gateway forwarding in trade.ts:fetchBalance.
  // 2. Does: Captures argv passed to runGateway when paperProvider=true and live=false.
  // 3. Why: Without forwarding --paper-provider, paper sizing silently drops back to dummy $100k SimulationAdapter equity.
  const seenGatewayArgs = [];
  const balance = await tradeModule.fetchBalance(false, null, {
    paperProvider: true,
    runGatewayCommandFn: (argv) => {
      seenGatewayArgs.push([...argv]);
      return { ok: true, EQUITY: 98080.12, USD: 93885.08 };
    },
  });
  assert.equal(balance.EQUITY, 98080.12);
  assert.equal(seenGatewayArgs.length, 1);
  assert.ok(seenGatewayArgs[0].includes('--paper-provider'), `Expected --paper-provider in ${JSON.stringify(seenGatewayArgs[0])}`);
  assert.ok(!seenGatewayArgs[0].includes('--live'));

  // 2. Strategy automation equity & zero-threshold preservation.
  assert.equal(typeof strategyModule.resolveSignalThreshold, 'function', 'resolveSignalThreshold helper must be exported');
  assert.equal(strategyModule.resolveSignalThreshold({ signal_threshold: 0 }), 0);
  assert.equal(strategyModule.resolveSignalThreshold({ signal_threshold: '0' }), 0);
  assert.equal(strategyModule.resolveSignalThreshold({ signal_threshold: undefined }), 0.65);

  const equityCalls = [];
  const resolvedEquity = await strategyModule.fetchAutomationEquity({
    isLive: false,
    broker: null,
    providerPaper: true,
    fetchBalanceFn: async (live, broker, opts) => {
      equityCalls.push({ live, broker, opts });
      return { EQUITY: 98080.12, USD: 93885.08 };
    },
  });
  assert.equal(resolvedEquity, 98080.12);
  assert.deepEqual(equityCalls, [{ live: false, broker: null, opts: { paperProvider: true } }]);
});

test('runAlpacaPaperLoop honors finite --passes count without hanging forever', async () => {
  let invocations = 0;
  const exitCode = await withTimeout(
    runAlpacaPaperLoop(1, {
      passes: 1,
      runAutomatedStrategies: async () => {
        invocations += 1;
        return 0;
      },
      settings: { feature_flags: { bot_autopilot: true } },
    }),
    1500,
    'runAlpacaPaperLoop hung instead of honoring passes=1',
  );
  assert.equal(exitCode, 0);
  assert.equal(invocations, 1);
});

test('polymarket paper trading defaults to repo storage/data/paper_trading and honors SOVEREIGN_POLYMARKET_PAPER_DIR', async () => {
  const expectedDefault = path.join(REPO_ROOT, 'storage', 'data', 'paper_trading');
  assert.equal(DEFAULT_STORAGE_DIR, expectedDefault);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poly-paper-hardening-'));
  const previousEnvDir = process.env.SOVEREIGN_POLYMARKET_PAPER_DIR;
  process.env.SOVEREIGN_POLYMARKET_PAPER_DIR = tmpDir;
  try {
    const result = await runPolymarketPaperRun({
      markets: [],
      fetchOrderBook: async () => ({ ok: false }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.storage_dir, tmpDir);
    assert.equal(fs.existsSync(path.join(tmpDir, 'portfolio.v1.json')), true);
  } finally {
    if (previousEnvDir === undefined) delete process.env.SOVEREIGN_POLYMARKET_PAPER_DIR;
    else process.env.SOVEREIGN_POLYMARKET_PAPER_DIR = previousEnvDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('live authorization gates fail closed when stdin is non-TTY or --json is passed without PIN', async () => {
  assert.equal(typeof tradeModule.authorizeLiveTradePin, 'function', 'authorizeLiveTradePin must be exported');

  const prevPin = process.env.SOVEREIGN_TRADE_PIN;
  const prevForceTui = process.env.SOVEREIGN_FORCE_TUI;
  const prevCi = process.env.CI;
  const stdoutDesc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  const stdinDesc = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');

  delete process.env.SOVEREIGN_TRADE_PIN;
  delete process.env.CI;
  process.env.SOVEREIGN_FORCE_TUI = 'true';
  Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });

  try {
    const tradeExit = await withTimeout(
      tradeModule.authorizeLiveTradePin(['buy', 'AAPL', '1', '--live']),
      1000,
      'authorizeLiveTradePin hung on interactive prompt with non-TTY stdin',
    );
    assert.equal(tradeExit, 1, 'authorizeLiveTradePin must fail closed with exit 1 when stdin is non-TTY');

    const jsonExit = await withTimeout(
      tradeModule.authorizeLiveTradePin(['buy', 'AAPL', '1', '--live', '--json']),
      1000,
      'authorizeLiveTradePin hung when --json was supplied',
    );
    assert.equal(jsonExit, 1, 'authorizeLiveTradePin must fail closed when --json is set');

    const polyAuth = await withTimeout(
      authorizePolymarketLive(['trade', '--live'], 'Polymarket test'),
      1000,
      'authorizePolymarketLive hung on interactive prompt with non-TTY stdin',
    );
    assert.equal(polyAuth, false, 'authorizePolymarketLive must fail closed when stdin is non-TTY');
  } finally {
    if (prevPin === undefined) delete process.env.SOVEREIGN_TRADE_PIN;
    else process.env.SOVEREIGN_TRADE_PIN = prevPin;
    if (prevForceTui === undefined) delete process.env.SOVEREIGN_FORCE_TUI;
    else process.env.SOVEREIGN_FORCE_TUI = prevForceTui;
    if (prevCi === undefined) delete process.env.CI;
    else process.env.CI = prevCi;
    if (stdoutDesc) Object.defineProperty(process.stdout, 'isTTY', stdoutDesc);
    if (stdinDesc) Object.defineProperty(process.stdin, 'isTTY', stdinDesc);
  }
});

test('ExecutionGateway with SimulationAdapter completes buy/sell without quarantined legacy sub-ledger warning', async () => {
  const gateway = new ExecutionGateway({
    dryRun: false,
    adapter: new SimulationAdapter(),
  });
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => {
    warnings.push(args.map((a) => String(a)).join(' '));
  };
  try {
    const buyOrder = { instrumentId: 'AAPL', side: 'buy', quantity: 1, type: 'market', price: 150 };
    await gateway.execute(buyOrder);
    assert.equal(buyOrder.status, 'filled');

    const sellOrder = { instrumentId: 'AAPL', side: 'sell', quantity: 1, type: 'market', price: 151 };
    await gateway.execute(sellOrder);
    assert.equal(sellOrder.status, 'filled');

    const ledgerWarnings = warnings.filter((line) => /Legacy direct mutation quarantined|LEDGER-SYNC/.test(line));
    assert.deepEqual(ledgerWarnings, [], `Unexpected legacy sub-ledger warnings: ${ledgerWarnings.join(' | ')}`);
  } finally {
    console.warn = origWarn;
  }
});

test('one-shot bot loops propagate non-zero child exit codes', async () => {
  const settings = { feature_flags: { bot_autopilot: true } };

  const polyFail = await runPaperBotLoop(1, {
    once: true,
    settings,
    checkAndCloseResolvedPositions: async () => ({ closed: [] }),
    commandPolymarket: async () => 1,
  });
  assert.equal(polyFail, 1);

  const polyOk = await runPaperBotLoop(1, {
    once: true,
    settings,
    checkAndCloseResolvedPositions: async () => ({ closed: [] }),
    commandPolymarket: async () => 0,
  });
  assert.equal(polyOk, 0);

  const alpacaFail = await runAlpacaPaperLoop(1, {
    once: true,
    settings,
    runAutomatedStrategies: async () => ({ ok: false, blocked: true }),
  });
  assert.equal(alpacaFail, 1);

  const mt5Fail = await runMt5BotLoop(1, {
    once: true,
    settings,
    runAutomatedStrategies: async () => 2,
  });
  assert.equal(mt5Fail, 2);
});

test('discoverAutomationStrategyFiles discovers curated and automated YAMLs without mutating strategies.yaml', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strat-discover-'));
  try {
    const registryPath = path.join(tmpDir, 'configs/trading/strategies.yaml');
    fs.mkdirSync(path.dirname(registryPath), { recursive: true });
    const registryBody = 'registry:\n  files:\n    - "configs/strategies/fixtures/paper_dca_test.yaml"\n';
    fs.writeFileSync(registryPath, registryBody, 'utf8');

    for (const rel of [
      'configs/strategies/_template.yaml',
      'configs/strategies/curated/mean_reversion.yaml',
      'configs/strategies/automated/auto_alpha.yaml',
      'configs/strategies/fixtures/paper_dca_test.yaml',
    ]) {
      const abs = path.join(tmpDir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, 'name: test\n', 'utf8');
    }

    const discovered = strategyModule.discoverAutomationStrategyFiles({ repoRoot: tmpDir });
    assert.deepEqual(discovered, [
      'configs/strategies/automated/auto_alpha.yaml',
      'configs/strategies/curated/mean_reversion.yaml',
      'configs/strategies/fixtures/paper_dca_test.yaml',
    ]);
    assert.equal(fs.readFileSync(registryPath, 'utf8'), registryBody, 'strategies.yaml must remain untouched');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('pageText and isRichTerminal bypass interactive pager/prompts when stdin is non-TTY or SOVEREIGN_NONINTERACTIVE=true', () => {
  const prevNonInteractive = process.env.SOVEREIGN_NONINTERACTIVE;
  const prevForceTui = process.env.SOVEREIGN_FORCE_TUI;
  const prevCi = process.env.CI;
  const stdoutDesc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  const stdinDesc = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const origLog = console.log;
  const printed = [];
  console.log = (...args) => printed.push(args.join(' '));

  try {
    delete process.env.CI;
    delete process.env.SOVEREIGN_FORCE_TUI;
    delete process.env.SOVEREIGN_NONINTERACTIVE;
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });

    assert.equal(isRichTerminal(), false, 'isRichTerminal must return false when stdin is non-TTY');
    pageText('doctor-line-1', []);
    assert.deepEqual(printed, ['doctor-line-1']);

    process.env.SOVEREIGN_FORCE_TUI = 'true';
    process.env.SOVEREIGN_NONINTERACTIVE = 'true';
    assert.equal(isRichTerminal(), false, 'SOVEREIGN_NONINTERACTIVE=true must override SOVEREIGN_FORCE_TUI');
  } finally {
    console.log = origLog;
    if (prevNonInteractive === undefined) delete process.env.SOVEREIGN_NONINTERACTIVE;
    else process.env.SOVEREIGN_NONINTERACTIVE = prevNonInteractive;
    if (prevForceTui === undefined) delete process.env.SOVEREIGN_FORCE_TUI;
    else process.env.SOVEREIGN_FORCE_TUI = prevForceTui;
    if (prevCi === undefined) delete process.env.CI;
    else process.env.CI = prevCi;
    if (stdoutDesc) Object.defineProperty(process.stdout, 'isTTY', stdoutDesc);
    if (stdinDesc) Object.defineProperty(process.stdin, 'isTTY', stdinDesc);
  }
});

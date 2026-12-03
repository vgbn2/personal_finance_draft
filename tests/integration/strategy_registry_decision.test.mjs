import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const {
  readStrategyRegistry,
  inspectStrategyFile,
  buildAutomationTrustDecision,
  buildStrategySizingDecision,
} = require(path.join(REPO_ROOT, 'frontend/cli/commands/strategies/strategy.js'));

test('registry -> real parser -> deterministic strategy decision with recorded fixture and live-default guard', () => {
  // 1. Input source: real strategy registry + recorded BTC bars fixture
  const registryFiles = readStrategyRegistry({ repoRoot: REPO_ROOT });
  assert.ok(registryFiles.length >= 2, `Expected >= 2 registered strategies, got ${registryFiles.length}`);
  assert.ok(registryFiles.includes('configs/strategies/curated/mean_reversion.yaml'));
  assert.ok(registryFiles.includes('configs/strategies/fixtures/paper_dca_test.yaml'));

  // 2. Transform: parse every registered YAML through the real strategy parser
  const parsed = registryFiles.map((filePath) => inspectStrategyFile(filePath, { repoRoot: REPO_ROOT }));
  for (const strategy of parsed) {
    assert.equal(strategy.exists, true, `${strategy.path} must exist`);
    assert.equal(strategy.ok, true, `${strategy.path} failed parse: ${strategy.issues.join(', ')}`);
  }

  const enabledStrategies = parsed.filter((strategy) => strategy.enabled === true);
  assert.ok(enabledStrategies.length >= 2, `Expected >= 2 enabled strategies, got ${enabledStrategies.length}`);

  // 3. Invariant: fixture-only strategies cannot be promoted/live defaults
  const fixtureStrategies = parsed.filter((strategy) => strategy.path.startsWith('configs/strategies/fixtures/'));
  assert.equal(fixtureStrategies.length, 1, 'Expected exactly 1 fixture strategy in registry');
  const paperFixture = fixtureStrategies[0];
  assert.equal(paperFixture.name, 'paper_dca_test');
  assert.equal(paperFixture.status, 'draft');
  assert.notEqual(paperFixture.status, 'live');
  assert.notEqual(paperFixture.status, 'promoted');
  assert.deepEqual(paperFixture.universe, ['AAPL', 'SPY']);
  assert.equal(paperFixture.risk.signal_threshold, 0);

  // 4. Deterministic decision with recorded market fixture (no network, no keys)
  const fixtureBarsPath = path.join(REPO_ROOT, 'tests/fixtures/real_bars_btc.json');
  const recordedPayload = JSON.parse(fs.readFileSync(fixtureBarsPath, 'utf8'));
  const recordedBars = Array.isArray(recordedPayload)
    ? recordedPayload
    : (Array.isArray(recordedPayload.sources) ? recordedPayload.sources : recordedPayload.bars);
  assert.ok(Array.isArray(recordedBars) && recordedBars.length >= 21, 'Recorded fixture must contain >= 21 bars');
  const lastBar = recordedBars[recordedBars.length - 1];
  const referencePrice = Number(lastBar.close);
  assert.ok(Number.isFinite(referencePrice) && referencePrice > 0, 'Last recorded bar must have valid close price');

  const unpromotedReport = {
    data_quality_ok: false,
    trust_assessment: { score: 0, verdict: 'unverified', oos_alpha_vs_buy_hold: null },
  };

  // Paper mode allows fixture strategy evaluation and produces deterministic sizing
  const paperTrust = buildAutomationTrustDecision(unpromotedReport, 70, false);
  assert.equal(paperTrust.allowed, true);

  const allocationUsd = 100000 * Number(paperFixture.risk.risk_weight || 0.05);
  const paperSizing = buildStrategySizingDecision({
    symbol: paperFixture.universe[1],
    allocationUsd,
    referencePrice,
    allowFractional: true,
  });
  assert.equal(paperSizing.ok, true);
  assert.ok(paperSizing.quantity > 0, 'Expected positive deterministic paper quantity');
  const computedNotional = Number(paperSizing.notional ?? (paperSizing.quantity * referencePrice));
  assert.ok(computedNotional > 0 && computedNotional <= allocationUsd + 1e-6);

  // Live mode fails closed for unpromoted/fixture strategies
  const liveTrust = buildAutomationTrustDecision(unpromotedReport, 70, true);
  assert.equal(liveTrust.allowed, false);
  assert.match(liveTrust.reason, /data quality is not verified/);
  assert.match(liveTrust.reason, /verdict=unverified/);
  assert.match(liveTrust.reason, /score=0\/100 < 70/);

  console.log(JSON.stringify({
    fixture: 'tests/fixtures/real_bars_btc.json',
    recorded_bars: recordedBars.length,
    reference_price: referencePrice,
    registry_count: registryFiles.length,
    parsed_ok_count: parsed.length,
    enabled_count: enabledStrategies.length,
    fixture_strategies: fixtureStrategies.map((s) => ({ name: s.name, status: s.status, path: s.path })),
    paper_decision: { allowed: paperTrust.allowed, quantity: paperSizing.quantity, notional: computedNotional },
    live_decision: { allowed: liveTrust.allowed, reason: liveTrust.reason },
  }));
});

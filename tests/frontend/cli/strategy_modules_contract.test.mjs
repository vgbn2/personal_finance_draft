import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);

test('migrated CLI strategy modules load via both CJS require and ESM import', async () => {
  const guardCjs = require('../../../frontend/cli/commands/strategies/automation_guard.ts');
  const propCjs = require('../../../frontend/cli/commands/strategies/prop_firm_profiles.ts');
  const presenterCjs = require('../../../frontend/cli/commands/strategies/strategy_presenter.ts');

  const guardEsm = await import('../../../frontend/cli/commands/strategies/automation_guard.ts');
  const propEsm = await import('../../../frontend/cli/commands/strategies/prop_firm_profiles.ts');
  const presenterEsm = await import('../../../frontend/cli/commands/strategies/strategy_presenter.ts');

  assert.equal(typeof guardCjs.reconcileAutomationInventory, 'function');
  assert.equal(typeof (guardEsm.default?.reconcileAutomationInventory ?? guardEsm.reconcileAutomationInventory), 'function');
  assert.equal(typeof propCjs.summarizePropFirmProfile, 'function');
  assert.equal(typeof (propEsm.default?.summarizePropFirmProfile ?? propEsm.summarizePropFirmProfile), 'function');
  assert.equal(typeof presenterCjs.isLiveEligibleStrategy, 'function');
  assert.equal(typeof (presenterEsm.default?.isLiveEligibleStrategy ?? presenterEsm.isLiveEligibleStrategy), 'function');
});

test('reconcileAutomationInventory fails closed when Alpaca exit check is blocked', async () => {
  const { reconcileAutomationInventory } = require('../../../frontend/cli/commands/strategies/automation_guard.ts');
  let loadStateCalled = false;
  const result = await reconcileAutomationInventory(['--paper'], {
    runExitCheck: async () => ({ blocked: true, sellsExecuted: 0, errors: ['broker_offline'] }),
    loadState: () => {
      loadStateCalled = true;
      return { positions: [], config: { maxPositions: 5 } };
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.blocked, true);
  assert.equal(result.reason, 'alpaca_inventory_unavailable');
  assert.equal(loadStateCalled, false, 'blocked exit reconciliation must never fall through to local state read');
});

test('prop_firm_profiles formatPropFirmRuleValue and summarizePropFirmProfile handle boundaries', () => {
  const { formatPropFirmRuleValue, summarizePropFirmProfile } = require('../../../frontend/cli/commands/strategies/prop_firm_profiles.ts');
  assert.equal(formatPropFirmRuleValue(null), 'n/a');
  assert.equal(formatPropFirmRuleValue(true), 'yes');
  assert.equal(formatPropFirmRuleValue(0.08), '8.0%');
  assert.equal(summarizePropFirmProfile(null), null);
});

test('CLI callers strategy.js and research_sweep.js resolve migrated .ts modules', () => {
  const strategyCli = require('../../../frontend/cli/commands/strategies/strategy.ts');
  const sweepCli = require('../../../frontend/cli/commands/research/research_sweep.ts');
  assert.equal(typeof strategyCli, 'object');
  assert.equal(typeof sweepCli, 'object');
});

test('slugifyStrategyName trims punctuation and runs in linear time on adversarial underscores', () => {
  const { slugifyStrategyName } = require('../../../frontend/cli/commands/strategies/strategy_presenter.ts');
  assert.equal(slugifyStrategyName('  Alpha--Beta_1  '), 'alpha_beta_1');
  assert.equal(slugifyStrategyName('___foo___bar___'), 'foo_bar');
  assert.equal(slugifyStrategyName('___'), '');
  assert.equal(slugifyStrategyName(''), '');
  assert.equal(slugifyStrategyName(null), '');

  const adversarial = `${'_'.repeat(50_000)}a${'_'.repeat(50_000)}`;
  const start = performance.now();
  const slug = slugifyStrategyName(adversarial);
  const elapsedMs = performance.now() - start;

  assert.equal(slug, 'a');
  assert.ok(elapsedMs < 200, `expected linear-time slugify, took ${elapsedMs.toFixed(2)}ms`);
});

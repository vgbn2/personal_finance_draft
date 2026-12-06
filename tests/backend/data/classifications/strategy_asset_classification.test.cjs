const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { classifyStrategyAssetMode, decorateStrategyRecord } = require('../../../../backend/research/strategies/registry.ts');
const { buildStrategyPlan, inspectStrategyFile } = require('../../../../frontend/cli/commands/strategies/strategy.ts');

function withTempPortfolioStrategy(t, run) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sovereign-asset-class-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const tempPath = path.join(tempDir, 'global_equity_rotation.yaml');
  const yaml = buildStrategyPlan('global_equity_rotation', {
    kind: 'ml',
    family: 'equities',
    lane: 'cross_asset',
    role: 'portfolio_optimization',
    universe: ['SPY', 'EFA', 'EEM'],
  });
  fs.writeFileSync(tempPath, yaml, 'utf8');
  return run(tempPath);
}

test('strategy asset mode helper separates single, multi-asset, and portfolio management', (t) => {
  const singleAsset = classifyStrategyAssetMode({
    name: 'single_asset_probe',
    universe: ['SPY'],
    lane: 'single_asset',
    role: 'strategy',
  });
  const multiAsset = classifyStrategyAssetMode(inspectStrategyFile('configs/strategies/curated/mean_reversion.yaml'));
  const portfolioManagement = withTempPortfolioStrategy(t, (tempPath) =>
    classifyStrategyAssetMode(inspectStrategyFile(tempPath)));

  assert.equal(singleAsset, 'single_asset');
  assert.equal(multiAsset, 'multi_asset_strategy');
  assert.equal(portfolioManagement, 'portfolio_management');
});

test('strategy registry decoration filters portfolio-management strategies and reports asset mode', (t) => {
  const meanReversion = decorateStrategyRecord(inspectStrategyFile('configs/strategies/curated/mean_reversion.yaml'));
  assert.equal(meanReversion.ok, true);
  assert.equal(meanReversion.asset_mode, 'multi_asset_strategy');
  assert.equal(meanReversion.asset_mode_label, 'Multi-Asset Strategy');

  withTempPortfolioStrategy(t, (tempPath) => {
    const portfolioStrategy = decorateStrategyRecord(inspectStrategyFile(tempPath));
    assert.equal(portfolioStrategy.ok, true);
    assert.equal(portfolioStrategy.asset_mode, 'portfolio_management');
    assert.equal(portfolioStrategy.asset_mode_label, 'Portfolio Management');

    const allStrategies = [meanReversion, portfolioStrategy];
    const portfolioOnly = allStrategies.filter((entry) => entry.asset_mode === 'portfolio_management');
    assert.equal(portfolioOnly.length, 1);
    assert.equal(portfolioOnly[0].name, 'global_equity_rotation');
  });
});

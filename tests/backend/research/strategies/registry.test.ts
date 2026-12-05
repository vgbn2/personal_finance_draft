const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const {
  classifyStrategyAssetMode,
  formatStrategyAssetModeLabel,
  formatStrategyGradeTag,
  inferStrategyTaxonomy,
  laneDisplayLabel,
  normalizeKey,
  normalizeStrategyPath,
  normalizeStrategyUniverse,
} = require('../../../../backend/research/strategies/registry.ts');

test('strategy asset mode helper separates single, multi-asset, and portfolio management', () => {
  const singleAsset = classifyStrategyAssetMode({
    name: 'single_asset_probe',
    universe: ['SPY'],
    lane: 'single_asset',
    role: 'strategy',
  });

  const multiAsset = classifyStrategyAssetMode({
    universe: ['SPY', 'QQQ'],
  });

  const portfolioManagement = classifyStrategyAssetMode({
    name: 'global_equity_rotation',
    universe: ['SPY', 'QQQ'],
  });

  assert.equal(singleAsset, 'single_asset');
  assert.equal(multiAsset, 'multi_asset_strategy');
  assert.equal(portfolioManagement, 'portfolio_management');
  assert.equal(classifyStrategyAssetMode({ asset_mode: 'single_asset', name: 'portfolio_rotation', universe: ['SPY', 'QQQ'] }), 'single_asset');
  assert.equal(classifyStrategyAssetMode({ asset_mode: 'multi_asset', universe: ['SPY'] }), 'single_asset');
});

test('registry taxonomy, normalization, and grade labels retain source behavior', () => {
  assert.equal(normalizeKey('  Multi Asset--V2!  '), 'multi_asset_v2');
  assert.equal(normalizeStrategyPath('configs/strategies/options/volatility.yaml'), 'configs/strategies/options/volatility.yaml');
  assert.deepEqual(inferStrategyTaxonomy({ name: 'pair_arb' }), {
    tier: 'trad',
    tier_label: 'Traditional & Crypto',
    family: 'pair_arb',
    lane: 'cross_asset',
    role: 'arbitrage',
  });
  assert.deepEqual(normalizeStrategyUniverse({ strategy_universe: [' SPY ', '', 'QQQ'] }), ['SPY', 'QQQ']);
  assert.equal(laneDisplayLabel('cross_asset'), 'Portfolio Optimization');
  assert.equal(formatStrategyAssetModeLabel('multi_asset_strategy'), 'Multi-Asset Strategy');
  assert.equal(formatStrategyGradeTag({ grade: 'a', score: 0 }), 'A / 0');
  assert.equal(formatStrategyGradeTag({}), 'draft');
});

test('grade index persists and reloads through the compiled registry in an isolated root', () => {
  const repoRoot = path.resolve(import.meta.dirname, '../../../..');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'strategy-registry-'));
  const tempRootPrefix = `${path.resolve(tempRoot)}${path.sep}`;

  try {
    fs.writeFileSync(path.join(tempRoot, 'package.json'), '{"type":"module"}\n');
    const buildRoot = path.join(tempRoot, 'builds', 'ts');
    const configPath = path.join(tempRoot, 'tsconfig.json');
    fs.writeFileSync(configPath, JSON.stringify({
      extends: path.join(repoRoot, 'tsconfig.json'),
      compilerOptions: {
        noEmit: false,
        outDir: buildRoot,
        rootDir: repoRoot,
        typeRoots: [path.join(repoRoot, 'node_modules', '@types')],
      },
      include: [path.join(repoRoot, 'backend/research/strategies/registry.ts')],
    }));

    const compilerPath = path.join(repoRoot, 'node_modules/typescript/bin/tsc');
    const compile = spawnSync(process.execPath, [compilerPath, '--project', configPath], {
      cwd: tempRoot,
      encoding: 'utf8',
    });
    assert.equal(compile.status, 0, compile.stderr || compile.stdout);

    const script = `
      import assert from 'node:assert/strict';
      import { pathToFileURL } from 'node:url';
      const registry = await import(pathToFileURL(${JSON.stringify(path.join(tempRoot, 'builds/ts/backend/research/strategies/registry.js'))}));
      const expectedIndex = ${JSON.stringify(path.join(tempRoot, 'storage/data/strategy_grade_index.json'))};
      assert.equal(registry.STRATEGY_GRADE_INDEX_PATH, expectedIndex);
      const stageRoot = ${JSON.stringify(tempRootPrefix)};
      assert.ok(registry.STRATEGY_GRADE_INDEX_PATH.startsWith(stageRoot));
      if (process.argv[1] === 'write') {
        const saved = registry.upsertStrategyGradeRecord({ path: 'configs/strategies/curated/isolated_probe.yaml', name: 'isolated_probe', grade: 'A', score: 91, verdict: 'pass' });
        assert.equal(saved.grade, 'A');
        assert.deepEqual(registry.readStrategyGradeIndex().strategies['configs/strategies/curated/isolated_probe.yaml'], saved);
      } else {
        const record = registry.getStrategyGradeRecord('configs/strategies/curated/isolated_probe.yaml');
        assert.equal(record.grade, 'A');
        assert.equal(record.score, 91);
        assert.equal(record.verdict, 'pass');
        assert.equal(registry.decorateStrategyRecord({ path: 'configs/strategies/curated/isolated_probe.yaml', name: 'isolated_probe' }).grade, 'A');
      }
    `;
    for (const phase of ['write', 'reload']) {
      const run = spawnSync(process.execPath, [
        '--permission',
        `--allow-fs-read=${tempRoot}`,
        `--allow-fs-write=${tempRoot}`,
        '--input-type=module',
        '-e',
        script,
        phase,
      ], {
        cwd: tempRoot,
        encoding: 'utf8',
      });
      assert.equal(run.status, 0, run.stderr || run.stdout);
    }

    const persistedIndex = path.join(tempRoot, 'storage/data/strategy_grade_index.json');
    assert.ok(fs.existsSync(persistedIndex));
    assert.equal(JSON.parse(fs.readFileSync(persistedIndex, 'utf8')).strategies['configs/strategies/curated/isolated_probe.yaml'].score, 91);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

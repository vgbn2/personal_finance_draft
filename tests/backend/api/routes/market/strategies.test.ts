const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const strategiesMod = require('../../../../../backend/api/routes/market/strategies.ts');
const strategiesRoute = strategiesMod.default || strategiesMod;
const {
  getStrategyRegistryPath,
  inspectStrategyFile,
  readStrategyRegistry,
  strategySectionPresent,
} = require('../../../../../frontend/cli/commands/strategies/strategy.ts');
const {
  parseStrategyYaml,
} = require('../../../../../frontend/cli/commands/strategies/strategy_presenter.ts');

test('strategies route preserves path, status mapping, and catalog shape', async () => {
  assert.equal(strategiesRoute.path, '/api/strategies');
  assert.equal(strategiesRoute.status({ ok: true }), 200);
  assert.equal(strategiesRoute.status({ ok: false }), 503);
  assert.equal(strategiesRoute.status(null), 503);

  const result = await strategiesRoute.handle();
  assert.equal(result.ok, true);
  assert.equal(result.type, 'strategy_catalog');
  assert.ok(Array.isArray(result.strategies));
  assert.equal(result.count, result.strategies.length);

  const optionsRow = result.strategies.find((entry: { name?: string }) => entry.name === 'options_trading');
  assert.ok(optionsRow, 'options_trading research row must be present in strategies catalog');
  assert.equal(optionsRow.surface, 'research');
  assert.equal(optionsRow.execution, false);
  assert.equal(optionsRow.role, 'research_signal');
});

test('registry helper reads real YAML and parses strategy fields and sections', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strategy-test-'));
  try {
    const yamlContent = [
      'engine: auto',
      'name: demo_momentum',
      'kind: momentum',
      'family: momentum',
      'lane: single_asset',
      'role: strategy',
      'status: draft',
      'enabled: true',
      'model: lstm_v1',
      'sections:',
      '  hypothesis: "momentum hypothesis"',
      '  universe:',
      '    - BTCUSDT',
      '  signals:',
      '    entry: "Signal > 0.7"',
      '  data:',
      '    required_sources:',
      '      - price_volume',
      '  features:',
      '    technical:',
      '      - return_fast',
      '    relative: []',
      '    orderflow: []',
      '    custom: []',
      '  indicators:',
      '    return_fast: true',
      '  indicator_periods:',
      '    return_fast: 1',
      '  risk:',
      '    signal_threshold: 0.72',
      '    max_holding_days: 5',
      '  promotion:',
      '    require_backtest: true',
      '  notes:',
      '    - "initial demo note"',
    ].join('\n');

    const strategyFile = path.join(tempDir, 'demo_momentum.yaml');
    fs.writeFileSync(strategyFile, yamlContent, 'utf8');

    const parsed = parseStrategyYaml(yamlContent);
    assert.equal(parsed.name, 'demo_momentum');
    assert.equal(parsed.enabled, true);
    assert.deepEqual(parsed.universe, ['BTCUSDT']);
    assert.equal(parsed.risk.signal_threshold, 0.72);

    assert.equal(strategySectionPresent(yamlContent, 'hypothesis'), true);
    assert.equal(strategySectionPresent(yamlContent, 'notes'), true);
    assert.equal(strategySectionPresent(yamlContent, 'nonexistent_section'), false);

    const inspected = inspectStrategyFile(strategyFile, { repoRoot: tempDir });
    assert.equal(inspected.exists, true);
    assert.equal(inspected.ok, true);
    if (!inspected.exists) {
      throw new Error('inspected strategy file must exist');
    }
    assert.equal(inspected.name, 'demo_momentum');
    assert.equal(inspected.family, 'momentum');
    assert.equal(inspected.lane, 'single_asset');
    assert.equal(inspected.role, 'strategy');
    assert.deepEqual(inspected.issues, []);

    const registryFile = path.join(tempDir, 'strategies.yaml');
    const registryContent = [
      'registry:',
      '  files:',
      `    - "${strategyFile}"`,
    ].join('\n');
    fs.writeFileSync(registryFile, registryContent, 'utf8');

    const files = readStrategyRegistry({ registryPath: registryFile });
    assert.deepEqual(files, [strategyFile]);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('registry parser enforces negative contracts for missing paths and malformed input', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strategy-neg-test-'));
  try {
    // 1. Missing registry path returns empty array
    const missingRegistryPath = path.join(tempDir, 'absent_strategies.yaml');
    const emptyRegistry = readStrategyRegistry({ registryPath: missingRegistryPath });
    assert.deepEqual(emptyRegistry, []);

    // 2. Missing strategy file returns exists: false, ok: false, issues: ['missing_file']
    const missingStrategyRel = 'configs/strategies/curated/nonexistent_strategy.yaml';
    const missingInfo = inspectStrategyFile(missingStrategyRel, { repoRoot: tempDir });
    assert.equal(missingInfo.exists, false);
    assert.equal(missingInfo.ok, false);
    assert.deepEqual(missingInfo.issues, ['missing_file']);

    // 3. Malformed rules_json throws SyntaxError rather than being swallowed
    const malformedYaml = [
      'name: broken_rules_strategy',
      'kind: momentum',
      'sections:',
      '  rules_json: "{ malformed json "',
    ].join('\n');
    assert.throws(
      () => parseStrategyYaml(malformedYaml),
      (err: unknown) => err instanceof SyntaxError,
      'malformed rules_json must throw SyntaxError',
    );

    // 4. inspectStrategyFile returns structured failure rather than crashing on malformed rules_json
    const malformedFile = 'configs/strategies/curated/broken_rules_strategy.yaml';
    fs.mkdirSync(path.join(tempDir, 'configs/strategies/curated'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, malformedFile), malformedYaml, 'utf8');
    const malformedInfo = inspectStrategyFile(malformedFile, { repoRoot: tempDir });
    assert.equal(malformedInfo.exists, true);
    assert.equal(malformedInfo.ok, false);
    assert.ok(
      malformedInfo.issues.some((issue: string) => issue.startsWith('invalid_strategy_yaml:')),
      `expected invalid_strategy_yaml issue, got ${JSON.stringify(malformedInfo.issues)}`,
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

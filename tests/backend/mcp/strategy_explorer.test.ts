const assert = require('node:assert/strict');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join, resolve } = require('node:path');
const test = require('node:test');
const { exploreStrategy, exploreStrategySchema } = require('../../../backend/mcp/tools/strategy_explorer.ts');
const { resolveRepoModulePath } = require('../../../backend/mcp/lib/repo_module.ts');

test('explore_strategy evaluates custom spec via quant_research_harness without stub error', async () => {
  const parsed = exploreStrategySchema.parse({
    name: 'mcp_test_momentum_1h',
    hypothesis: 'Verify MCP explore_strategy integration with quant_research_harness',
    family: 'momentum',
    universe: ['SPY'],
    save_yaml: false,
  });
  const res = await exploreStrategy(parsed);
  assert.notEqual(res.isError, true);
  assert.equal(res.content.length, 1);
  const payload = JSON.parse(res.content[0].text);
  assert.equal(payload.ok, true);
  assert.ok(['PASS', 'REJECT'].includes(payload.status));
  assert.equal(payload.strategy_name, 'mcp_test_momentum_1h');
  assert.equal(typeof payload.checksum, 'string');
});

test('explore_strategy runs autonomous cycle when name/hypothesis omitted', async () => {
  const parsed = exploreStrategySchema.parse({
    family: 'momentum',
    universe: ['BTCUSDT'],
    save_yaml: false,
  });
  const res = await exploreStrategy(parsed);
  assert.notEqual(res.isError, true);
  const payload = JSON.parse(res.content[0].text);
  assert.equal(payload.ok, true);
  assert.ok(['PASS', 'REJECT'].includes(payload.status));
  assert.ok(payload.record);
});

test('backend/mcp package.json and tsconfig.json align on dist/mcp/index.js', () => {
  const mcpDir = resolve(__dirname, '../../../backend/mcp');
  const pkg = JSON.parse(readFileSync(resolve(mcpDir, 'package.json'), 'utf8'));
  const tsconfig = JSON.parse(readFileSync(resolve(mcpDir, 'tsconfig.json'), 'utf8'));
  assert.equal(tsconfig.compilerOptions.outDir, '../../dist');
  assert.equal(pkg.main, '../../dist/mcp/index.js');
  assert.equal(pkg.scripts.start, 'node ../../dist/mcp/index.js');
  assert.equal(existsSync(resolve(mcpDir, '../../frontend/cli/main.ts')), true);
});

test('resolveRepoModulePath prefers compiled JS when compiled=true and TS source when compiled=false', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'mcp-repo-mod-'));
  try {
    const rel = 'backend/api/auth/access_policy';
    const tsPath = join(tempRoot, `${rel}.ts`);
    const jsPath = join(tempRoot, 'builds', 'ts', `${rel}.js`);
    mkdirSync(dirname(tsPath), { recursive: true });
    mkdirSync(dirname(jsPath), { recursive: true });
    writeFileSync(tsPath, '// ts\n', 'utf8');
    writeFileSync(jsPath, '// js\n', 'utf8');

    assert.equal(resolveRepoModulePath(rel, { repoRoot: tempRoot, compiled: false }), tsPath);
    assert.equal(resolveRepoModulePath(rel, { repoRoot: tempRoot, compiled: true }), jsPath);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

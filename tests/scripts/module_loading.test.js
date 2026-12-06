const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

// Optional packages not installed in dev — don't fail for these
const KNOWN_OPTIONAL = ['@mathieuc/tradingview'];

function loadCheck(entryRelPath) {
  const result = spawnSync(process.execPath, ['-e', `
    try {
      require('./${entryRelPath}');
    } catch (e) {
      const known = ${JSON.stringify(KNOWN_OPTIONAL)};
      if (known.some(dep => e.message.includes(dep))) process.exit(0);
      process.stderr.write(e.stack + '\\n');
      process.exit(1);
    }
  `], { cwd: REPO_ROOT, encoding: 'utf8' });
  return result;
}

test('sovereign_cli entry point loads without broken requires', () => {
  const result = loadCheck('frontend/cli/sovereign_cli.ts');
  assert.equal(result.status, 0, `sovereign_cli failed to load:\n${result.stderr}`);
});

test('backend api entry point loads without broken requires', () => {
  const result = loadCheck('backend/api/app.ts');
  assert.equal(result.status, 0, `backend/api/app.ts failed to load:\n${result.stderr}`);
});

test('legacy #shared/* subpath imports fail closed after domain split', () => {
  const result = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    for (const legacy of ['#shared/market_validation', '#shared/indicators', '#shared/backtest']) {
      assert.throws(() => require(legacy), { code: 'ERR_PACKAGE_IMPORT_NOT_DEFINED' });
    }
    require('./backend/research/contracts/analysis/validation.ts');
    require('./backend/research/analytics/indicators/indicators.ts');
    require('./backend/research/backtest/backtest.ts');
  `], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(result.status, 0, `domain module loading check failed:\n${result.stderr}`);
});

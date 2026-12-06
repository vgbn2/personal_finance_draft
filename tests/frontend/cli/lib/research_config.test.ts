import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { loadResearchConfig } = require('../../../../frontend/cli/lib/research_config.ts');

test('loads source research defaults with numeric values and nested grids', () => {
  const config = loadResearchConfig();
  assert.equal((config.historical_defaults as { fallback_days: number }).fallback_days, 1825);
  assert.equal((config.backtest_defaults as { threshold: number }).threshold, 0.55);
  assert.deepEqual(config.optimization_grid, { rsi: [7, 14, 21], atr: [7, 14, 21], bollinger: [10, 20, 30], volatility: [10, 20, 60] });
});

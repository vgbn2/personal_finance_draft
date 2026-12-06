import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeStrategyId, normalizeSymbol } from '../../../../backend/data/ingestion/validation/normalized.ts';

test('normalizeSymbol and normalizeStrategyId trim underscores cleanly', () => {
  assert.equal(normalizeSymbol('  btc/usdt  '), 'BTC_USDT');
  assert.equal(normalizeSymbol('___AAPL___'), 'AAPL');
  assert.equal(normalizeSymbol('___'), null);
  assert.equal(normalizeStrategyId('  Alpha--Beta_1  '), 'alpha_beta_1');
  assert.equal(normalizeStrategyId('___'), null);
});

test('normalizeSymbol and normalizeStrategyId run in linear time on adversarial underscore inputs', () => {
  const symbolInput = `${'_'.repeat(50_000)}BTC`;
  const symbolStart = performance.now();
  const symbolResult = normalizeSymbol(symbolInput);
  const symbolElapsedMs = performance.now() - symbolStart;
  assert.equal(symbolResult, 'BTC');
  assert.ok(symbolElapsedMs < 200, `expected linear-time normalizeSymbol, took ${symbolElapsedMs.toFixed(2)}ms`);

  const strategyInput = `${'_'.repeat(50_000)}alpha_1${'_'.repeat(50_000)}`;
  const strategyStart = performance.now();
  const strategyResult = normalizeStrategyId(strategyInput);
  const strategyElapsedMs = performance.now() - strategyStart;
  assert.equal(strategyResult, 'alpha_1');
  assert.ok(strategyElapsedMs < 200, `expected linear-time normalizeStrategyId, took ${strategyElapsedMs.toFixed(2)}ms`);
});

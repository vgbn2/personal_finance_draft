const assert = require('node:assert/strict');
const test = require('node:test');
const {
  FEATURE_NAMES,
  MODEL_ALIASES,
  ONNX_MODEL_NAMES,
  compareModels,
  modelCandidates,
  onnxModelCandidates,
  perSymbolWinners,
  resolveModel,
  scoreModel,
} = require('../../../../../backend/research/analytics/ML_models/models.ts');

test('handcrafted scoring candidates are explicitly research-only', () => {
  assert.ok(modelCandidates.length > 0);
  for (const candidate of modelCandidates) {
    assert.equal(candidate.status, 'handcrafted_heuristic');
    assert.equal(candidate.trained, false);
    assert.equal(candidate.decision_ready, false);
    assert.equal(candidate.decision_scope, 'research_baseline_only');
    assert.match(candidate.description, /not a trained model/i);
  }

  const report = compareModels({ features: [] });
  assert.equal(report.trained_candidate_count, 0);
  assert.equal(report.decision_ready, false);
  assert.match(report.decision_warning, /research-only/i);
});

test('exports feature names, aliases, and ONNX dispatch metadata without asserting inference', () => {
  assert.deepEqual(FEATURE_NAMES, [
    'return_fast', 'return_slow', 'volatility', 'rsi', 'macd', 'atr',
    'smc_score', 'divergence_score', 'gamma', 'theta', 'vega', 'kalman',
  ]);
  assert.equal(MODEL_ALIASES.xgboost, 'xgboost_v1');
  assert.deepEqual([...ONNX_MODEL_NAMES], ['xgboost_v1', 'logistic_v1', 'regime_classifier']);
  for (const name of ONNX_MODEL_NAMES) {
    const model = resolveModel(name);
    assert.equal(model.name, name);
    assert.equal(model.status, 'onnx_model');
  }
  assert.equal(onnxModelCandidates.length, 3);
  assert.equal(resolveModel('logistic_regression').name, 'logistic_regression_v0');
});

test('resolveModel preserves ONNX alias resolution and precomputed prediction fallback behavior', () => {
  assert.equal(resolveModel('xgboost_v1').family, 'onnx');
  assert.equal(resolveModel('logistic_v1').status, 'onnx_model');
  assert.equal(resolveModel('random_forest').name, 'random_forest_v0');
  const base = { key: 'SPY', symbol: 'SPY', as_of: '2026-01-01', close: 100 };
  const up = resolveModel('xgboost_v1').predict({ ...base, _onnxPred: { direction: 'up', confidence: 0.72 } });
  assert.equal(up.direction, 'long');
  assert.equal(up.confidence, 0.72);
  const down = resolveModel('logistic_v1').predict({ ...base, _onnxPred: { direction: 'down', confidence: 0.65 } });
  assert.equal(down.direction, 'flat');
  const uncomputed = resolveModel('xgboost_v1').predict(base);
  assert.equal(uncomputed.direction, 'flat');
  assert.equal(uncomputed.confidence, 0);
});

test('scoreModel and compareModels retain deterministic source backtest formulas and ordering', () => {
  const oneLongModel = {
    name: 'test-heuristic',
    family: 'test',
    status: 'handcrafted_heuristic',
    description: 'deterministic test model',
    predict: () => ({ direction: 'long', confidence: 0.8, raw_score: 0.2, bull_bear_score: 60 }),
  };
  const features = [
    { key: 'SPY', symbol: 'SPY', as_of: '2026-01-03', close: 120 },
    { key: 'SPY', symbol: 'SPY', as_of: '2026-01-01', close: 100 },
    { key: 'SPY', symbol: 'SPY', as_of: '2026-01-02', close: 110 },
  ];
  const scored = scoreModel(features, oneLongModel, 1, 0.55);
  assert.equal(scored.trades, 2);
  assert.equal(scored.hit_rate, 1);
  assert.ok(Math.abs(scored.expectancy - (0.1 + 10 / 110) / 2) < 1e-12);
  assert.ok(Math.abs(scored.total_return - 0.2) < 1e-12);
  assert.deepEqual(scored.sample_trades.map((trade: Record<string, any>) => [trade.entry_time, trade.exit_time]), [
    ['2026-01-01', '2026-01-02'], ['2026-01-02', '2026-01-03'],
  ]);
  const comparison = compareModels({ features }, { horizon: 1, threshold: 0.55 });
  assert.equal(comparison.feature_count, 3);
  assert.equal(comparison.candidate_count, modelCandidates.length);
  assert.equal(comparison.models.length, modelCandidates.length);
  assert.deepEqual(comparison.models.map((model: Record<string, any>) => model.robustness_score),
    [...comparison.models].map((model: Record<string, any>) => model.robustness_score).sort((a, b) => b - a));
});

test('per-symbol winner projection ranks present models by source metrics', () => {
  const report = compareModels({ features: [
    { key: 'AAA', symbol: 'AAA', as_of: '2026-01-01', close: 100, return_slow: 0.1 },
    { key: 'AAA', symbol: 'AAA', as_of: '2026-01-02', close: 110, return_slow: 0.1 },
    { key: 'AAA', symbol: 'AAA', as_of: '2026-01-03', close: 121, return_slow: 0.1 },
  ] }, { horizon: 1 });
  const winners = perSymbolWinners(report.models);
  assert.deepEqual(winners.map(({ symbol }: Record<string, any>) => symbol), ['AAA']);
  assert.equal(winners[0]?.winner, winners[0]?.candidates[0]?.model);
  assert.ok((winners[0]?.candidates.length ?? 0) > 0);
});

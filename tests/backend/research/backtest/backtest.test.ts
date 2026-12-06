const assert = require('node:assert/strict');
const test = require('node:test');
const {
  historicalTailRisk,
  monteCarloStress,
  renderEquityCurveChart,
  rollingWalkForward,
  runBacktest,
  runBacktestJs,
  splitFeatureFrame,
} = require('../../../../backend/research/backtest/backtest.ts');
const { BOLD, GREEN, SEMANTIC, status, stripAnsi } = require('../../../../frontend/cli/lib/ansi.ts');

test('ANSI helpers emit and strip the source terminal sequences', () => {
  assert.equal(BOLD, '\u001b[1m');
  assert.equal(SEMANTIC.SUCCESS, GREEN);
  assert.equal(stripAnsi(status('ok', 'ready')), 'ready');
  assert.equal(stripAnsi(null), '');
});

test('historical tail risk and seeded Monte Carlo preserve deterministic numeric outputs', () => {
  assert.deepEqual(historicalTailRisk([-0.2, -0.1, 0.1, 0.3], 0.25), {
    alpha: 0.25, value_at_risk: -0.125, expected_shortfall: -0.2, tail_count: 1, sample_size: 4,
  });
  const first = monteCarloStress([0.1, -0.05, 0.02], { runs: 10, seed: 'fixed' });
  const second = monteCarloStress([0.1, -0.05, 0.02], { runs: 10, seed: 'fixed' });
  assert.deepEqual(first, second);
  assert.equal(first?.runs, 100);
  assert.equal(monteCarloStress([], {}), null);
  assert.equal(monteCarloStress([0.1], { runs: 0 }), null);
});

test('JS backtest, date filtering, split, walk-forward, and chart use real deterministic rows', () => {
  const features = Array.from({ length: 18 }, (_, index) => ({
    key: 'SPY', symbol: 'SPY', timeframe: '1d', family: 'equities',
    as_of: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
    close: 100 + index,
    return_slow: 0.02,
    rsi: 40,
  }));
  const frame = { features };
  const result = runBacktestJs(frame, {
    engine: 'js', model: 'momentum_baseline_v0', horizon: 2, threshold: 0.5,
    from: features[2]!.as_of, to: features[15]!.as_of, monteCarloRuns: 0, propFirm: 'off',
  });
  assert.equal(result.engine, 'sovereign_js');
  assert.ok(result.trade_logs.length > 0);
  assert.equal(result.trade_logs[0]?.entry_time, features[2]?.as_of);
  assert.equal(result.metrics.monte_carlo, null);
  assert.equal(runBacktest({ features: [] }).error_code, 'data_unavailable');

  const split = splitFeatureFrame(frame, 0.6);
  assert.equal(split.train.features.length + split.test.features.length, features.length);
  const walk = rollingWalkForward(frame, runBacktest, {
    folds: 2,
    backtestOptions: { engine: 'js', model: 'momentum_baseline_v0', horizon: 2, monteCarloRuns: 0, propFirm: 'off' },
  });
  assert.equal(walk.ok, true);
  assert.ok((walk.folds_run ?? 0) > 0);
  assert.equal('equity_curve' in (walk.folds[0]?.out_of_sample ?? {}), false);

  const chart = renderEquityCurveChart([{ label: 'SPY', points: [
    { timestamp: '2026-01-01', equity: 1 }, { timestamp: '2026-01-02', equity: 1.1 },
  ] }], { width: 24, height: 8 });
  assert.match(chart, /Equity Curve/);
  assert.match(chart, /SPY/);
});

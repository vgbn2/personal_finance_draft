const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { calculateRollingFeatureFrame } = require('../../../../backend/research/analytics/indicators/indicators.ts');
const {
  assessPropFirmSuitability,
  historicalTailRisk,
  monteCarloStress,
  renderEquityCurveChart,
  rollingWalkForward,
  runBacktest,
  withEngineProvenance,
} = require('../../../../backend/research/backtest/backtest.ts');
const { normalizeProfile } = require('../../../../backend/execution/risk_management/prop_firms.ts');

type SourceFeature = { key: string; symbol: string; as_of: string; close: number; [key: string]: unknown };
function validSourceFeatures(rows: Record<string, unknown>[]): SourceFeature[] {
  return rows.filter((row): row is SourceFeature =>
    typeof row.key === 'string' && typeof row.symbol === 'string' &&
    typeof row.as_of === 'string' && typeof row.close === 'number',
  );
}

test('source contract: empty backtest input fails closed with data_unavailable', () => {
  const result = runBacktest({ features: [] });
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.equal(result.error_code, 'data_unavailable');
});

test('source contract: chart renders a comparison of multiple strategy curves', () => {
  const chart = renderEquityCurveChart([
    {
      label: 'defensive_rotation',
      points: [
        { timestamp: '2025-01-01T00:00:00.000Z', equity: 1.0 },
        { timestamp: '2025-01-02T00:00:00.000Z', equity: 1.1 },
        { timestamp: '2025-01-03T00:00:00.000Z', equity: 1.3 },
      ],
    },
    {
      label: 'trend_following',
      points: [
        { timestamp: '2025-01-01T00:00:00.000Z', equity: 1.0 },
        { timestamp: '2025-01-02T00:00:00.000Z', equity: 0.95 },
        { timestamp: '2025-01-03T00:00:00.000Z', equity: 1.05 },
      ],
    },
  ], { width: 24, height: 8 });

  assert.match(chart, /Equity Curve/);
  assert.match(chart, /Legend:/);
  assert.match(chart, /defensive_rotation/);
  assert.match(chart, /trend_following/);
});

test('source contract: deterministic risk helpers retain seeded results', () => {
  const returns = [0.03, -0.02, 0.01, -0.05, 0.04, -0.01];
  const tailRisk = historicalTailRisk(returns, 0.05);
  const mcA = monteCarloStress(returns, { runs: 120, seed: 'demo' });
  const mcB = monteCarloStress(returns, { runs: 120, seed: 'demo' });

  assert.equal(tailRisk?.alpha, 0.05);
  assert.ok(Number.isFinite(tailRisk?.value_at_risk));
  assert.ok(Number.isFinite(tailRisk?.expected_shortfall));
  assert.deepEqual(mcA, mcB);
  assert.equal(mcA?.runs, 120);
});

test('source contract: JavaScript backtest preserves cost, trade, and bounded stress outputs', () => {
  const start = Date.UTC(2026, 0, 1);
  const bars = Array.from({ length: 160 }, (_, index) => {
    const timestamp = new Date(start + index * 86_400_000).toISOString();
    return {
      family: 'equities',
      symbol: 'SPY',
      timeframe: '1d',
      timestamp,
      open: 100,
      high: 102,
      low: 99,
      close: 100 + index * 0.2,
      volume: 1000,
      provider: 'sample',
    };
  });
  const calculated = calculateRollingFeatureFrame(bars, 2);
  const frame = { ...calculated, features: validSourceFeatures(calculated.features) };
  const result = runBacktest(frame, {
    threshold: 0.5,
    horizon: 3,
    costBps: 5,
    feeBps: 2,
    slippageBps: 3,
    tailAlpha: 0.05,
    monteCarloRuns: 200,
    timeframe: '1d',
    engine: 'js',
    propFirm: 'off',
  });

  assert.equal(typeof result.metrics?.net_return, 'number');
  assert.equal(typeof result.metrics?.max_drawdown, 'number');
  for (const key of ['sharpe_ratio', 'sortino_ratio', 'win_rate', 'expected_value', 'tail_risk', 'monte_carlo']) {
    assert.ok(Object.prototype.hasOwnProperty.call(result.metrics, key));
  }
  assert.ok(Array.isArray(result.trade_logs));
  assert.equal(result.trade_logs[0]?.provider, 'sample');
  assert.equal(result.trade_logs[0]?.fee_bps, 2);
  assert.equal(result.trade_logs[0]?.slippage_bps, 3);
  assert.equal(result.trade_logs[0]?.holding_period_bars, 3);
  assert.equal(result.timeframe, '1d');
  assert.ok(Array.isArray(result.trades));
  const mc = result.metrics?.monte_carlo;
  assert.ok(mc && typeof mc === 'object');
  const stress = mc as Record<string, unknown>;
  for (const key of ['worst_path', 'median_path']) {
    const path = stress[key];
    assert.ok(path && typeof path === 'object');
    const points = (path as Record<string, unknown>).equity_curve;
    assert.ok(Array.isArray(points));
    assert.ok((points as unknown[]).length <= 50);
  }
});

test('source contract: explicit JS fallback provenance is machine-readable and not degraded', () => {
  const fallback = withEngineProvenance(
    { engine: 'sovereign_js', metrics: {} },
    'cpp_native',
    'native_result_invalid',
  );
  assert.equal(fallback.engine_requested, 'cpp_native');
  assert.equal(fallback.engine_actual, 'sovereign_js');
  assert.equal(fallback.degraded, true);
  assert.equal(fallback.fallback_reason, 'native_result_invalid');

  const js = runBacktest({ features: [
    { key: 'AAPL:1d:2026-01-01', symbol: 'AAPL', timeframe: '1d', as_of: '2026-01-01T00:00:00Z', close: 150 },
  ], skipped: [] }, { engine: 'js' });
  assert.equal(js.engine_requested, 'js');
  assert.equal(js.engine_actual, 'sovereign_js');
  assert.equal(js.degraded, false);
  assert.equal(js.fallback_reason, null);
});

test('source contract: walk-forward returns compact fold metrics and aggregates', () => {
  const start = Date.UTC(2026, 0, 1);
  const bars = Array.from({ length: 60 }, (_, index) => {
    const timestamp = new Date(start + index * 86_400_000).toISOString();
    return {
      family: 'equities',
      symbol: 'SPY',
      timeframe: '1d',
      timestamp,
      open: 100,
      high: 102,
      low: 99,
      close: 100 + index * 0.1,
      volume: 1000,
    };
  });
  const calculated = calculateRollingFeatureFrame(bars, 2);
  const frame = { ...calculated, features: validSourceFeatures(calculated.features) };
  const result = rollingWalkForward(frame, runBacktest, {
    folds: 2,
    backtestOptions: { engine: 'js', threshold: 0.5, horizon: 3 },
  });

  assert.equal(result.ok, true, `walk-forward failed: ${String(result.reason)}`);
  assert.ok((result.folds_run ?? 0) >= 1);
  assert.ok(result.aggregate);
  assert.ok(Object.prototype.hasOwnProperty.call(result.aggregate, 'mean_oos_return'));
  assert.ok(Object.prototype.hasOwnProperty.call(result.aggregate, 'positive_oos_rate'));
  assert.ok(Array.isArray(result.folds) && result.folds.length > 0);
  assert.equal('equity_curve' in (result.folds[0]?.out_of_sample ?? {}), false);
  assert.equal('trade_logs' in (result.folds[0]?.out_of_sample ?? {}), false);
  assert.equal('equity_curve' in (result.folds[0]?.in_sample ?? {}), false);
  assert.equal('trade_logs' in (result.folds[0]?.out_of_sample ?? {}), false);
});

test('source contract: selected prop-firm profile is applied and opt-out is honored', () => {
  const profile = {
    id: 'low_variance_2_step',
    name: 'Low Variance 2-Step',
    firm: 'Example Firm',
    account_type: 'two_step',
    step_count: 2,
    rules: {
      max_daily_loss: 0.04,
      max_total_loss: 0.06,
      min_trading_days: 4,
      profit_target: 0.1,
      consistency_cap: 0.35,
      max_news_window_minutes: 2,
      allow_overnight: false,
      allow_weekend: false,
      allow_hedging: false,
      allow_ea: true,
    },
  };
  const result = assessPropFirmSuitability(
    { net_return: 0.12, max_drawdown: 0.03, time_weighted_variance: 0.0002 },
    [
      { net_return: 0.02, exit_time: '2026-01-01T00:00:00Z', holding_period_bars: 10 },
      { net_return: 0.03, exit_time: '2026-01-02T00:00:00Z', holding_period_bars: 10 },
      { net_return: 0.01, exit_time: '2026-01-03T00:00:00Z', holding_period_bars: 10 },
      { net_return: 0.04, exit_time: '2026-01-04T00:00:00Z', holding_period_bars: 10 },
    ],
    { propFirmProfile: normalizeProfile(profile) },
  );

  assert.equal(result?.profile_id, 'low_variance_2_step');
  assert.equal(result?.account_type, 'two_step');
  assert.equal(result?.firm, 'Example Firm');
  assert.equal(result?.passable, true);
  assert.equal(assessPropFirmSuitability(
    { net_return: 0.12, max_drawdown: 0.03, time_weighted_variance: 0.0002 },
    [],
    { propFirm: 'none' },
  ), null);
});

const nativeBinary = path.join(os.tmpdir(), 'finance-migration/native/sovereign_wealth');
test('source contract: real native frame backend executes deterministic fixture', {
  skip: !fs.existsSync(nativeBinary) || process.env.SOVEREIGN_BACKEND_BIN !== nativeBinary,
}, () => {
  assert.equal(process.env.SOVEREIGN_BACKEND_BIN, nativeBinary);
  assert.notEqual(process.env.SOVEREIGN_DISABLE_CPP, '1');
  assert.notEqual(process.env.SOVEREIGN_DISABLE_CPP, 'true');
  const start = Date.UTC(2026, 0, 1);
  const bars = Array.from({ length: 90 }, (_, index) => {
      const timestamp = new Date(start + index * 86_400_000).toISOString();
      return {
        family: 'equities',
        symbol: 'SPY',
        timeframe: '1d',
        timestamp,
        open: 100 + index * 0.1,
        high: 102 + index * 0.1,
        low: 99 + index * 0.1,
        close: 100 + index * 0.2,
        volume: 1000 + index,
      };
  });
  const calculated = calculateRollingFeatureFrame(bars, 2);
  const frame = { ...calculated, features: validSourceFeatures(calculated.features) };
  const result = runBacktest(frame, {
      threshold: 0.5,
      horizon: 3,
      monteCarloRuns: 20,
      engine: 'js_model',
      propFirm: 'off',
  });

  assert.match(String(result.engine), /cpp|sovereign/i);
  assert.ok(Array.isArray(result.equity_curve) && result.equity_curve.length > 0);
  const metrics = result.metrics;
  assert.ok(metrics && typeof metrics === 'object');
  const monteCarlo = (metrics as Record<string, unknown>).monte_carlo;
  assert.ok(monteCarlo && typeof monteCarlo === 'object');
  assert.equal((monteCarlo as Record<string, unknown>).runs, 20);
});

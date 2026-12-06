import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const {
  annualizedReturn,
  backtestSummaryPayload,
  buildTrustAssessment,
  clipVisible,
  renderReturnTape,
  renderVerdictBlock,
  visibleLength,
} = require('../../../../../frontend/cli/commands/research/research_render.ts');

const metrics = {
  net_return: 0.2,
  trades: 80,
  max_drawdown: 0.2,
  profit_factor: 1.5,
  sharpe_ratio: 1,
  sortino_ratio: 1.2,
  average_win: 0.03,
  average_loss: -0.02,
  payoff_ratio: 1.5,
  win_rate: 0.6,
  expected_value: 0.01,
  time_weighted_variance: 0.001,
  time_weighted_stddev: 0.03,
};

test('renderer clips ANSI text by visible width and keeps return tape output stable', () => {
  const colored = '\u001b[31mabcdef\u001b[0m';
  assert.equal(visibleLength(colored), 6);
  assert.equal(clipVisible(colored, 5), 'ab...');
  assert.match(renderReturnTape([{ equity: 100 }, { equity: 120 }, { equity: 90 }]), /End\s+ -10\.0%/);
  assert.match(renderReturnTape([]), /no return path available/);
});

test('trust assessment preserves provenance, data quality, and research readiness deductions', () => {
  const assessment = buildTrustAssessment({
    source_mode: 'live',
    metrics: { ...metrics, monte_carlo: { probability_of_loss: 0.3 } },
    data_quality_summary: { total_records: 100, freshness_warnings: 30, risk: 'watch' },
  }, {
    metrics: { net_return: 0.02, trades: 25 },
    benchmarks: { buy_hold_equal_weight: { net_return: 0.05 } },
  });

  assert.equal(assessment.score, 15);
  assert.equal(assessment.grade, 'F');
  assert.equal(assessment.verdict, 'do-not-trust-yet');
  assert.ok(Math.abs(Number(assessment.oos_alpha_vs_buy_hold) + 0.03) < 1e-12);
  assert.equal(assessment.freshness_warning_ratio, 0.3);
  assert.ok(assessment.warnings.includes('data freshness/provenance needs review'));
});

test('summary payload retains trust evidence and scientific return calculations', () => {
  const payload = backtestSummaryPayload({
    generated_at: '2026-06-01T00:00:00.000Z',
    source_mode: 'live',
    engine: 'sovereign_js',
    data_quality_ok: true,
    trust_assessment: { grade: 'B', score: 78, verdict: 'researchable', warnings: ['walk-forward not run'] },
    strategy: 'demo',
    strategy_source: 'configs/strategies/demo.yaml',
    strategy_universe: ['SPY'],
    strategy_asset_mode: 'single_asset',
    model: 'cnn_v0',
    timeframe: '1d',
    period: {},
    threshold: 0.55,
    data_start: '2025-01-01T00:00:00.000Z',
    data_end: '2026-01-01T00:00:00.000Z',
    oos_start_at: '2025-07-01T00:00:00.000Z',
    oos_end_at: '2026-01-01T00:00:00.000Z',
    trades: [],
    metrics,
  }, {
    metrics: { net_return: 0.05, trades: 20, expected_value: 0.002, max_drawdown: 0.1 },
  }, 'out.json');

  assert.equal(payload.trust_assessment?.grade, 'B');
  assert.equal(payload.source_mode, 'live');
  assert.ok(Math.abs(Number(payload.annualized_return) - 0.2) < 0.001);
  assert.equal(payload.strategy_asset_mode, 'single_asset');
  assert.equal(annualizedReturn(-1, '2025-01-01', '2026-01-01'), null);
});

test('verdict renderer keeps trust failures from becoming a proceed action', () => {
  const verdict = renderVerdictBlock({
    trust_gate: { grade: 'F', verdict: 'do-not-trust-yet', warnings: ['insufficient evidence'] },
    metrics: { ...metrics, prop_firm: { passable: false, profile_name: 'evaluation' } },
    out_of_sample: { metrics: { net_return: -0.1 } },
    trades: [],
    strategy: 'demo',
    model: 'cnn_v0',
  });

  assert.match(verdict, /DO NOT TRADE/);
  assert.match(verdict, /insufficient evidence/);
  assert.doesNotMatch(verdict, /PROCEED/);
});

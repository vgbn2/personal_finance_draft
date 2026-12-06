const assert = require('node:assert/strict');
const os = require('node:os');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { signalStatus } = require('../../../../backend/api/services/cli_executor_signals.ts');

type SignalPayload = {
  type: string;
  source: string;
  signals: [ { active: boolean; expired: boolean; promoted: boolean; reason: string }, ...Array<{ active: boolean; expired: boolean; promoted: boolean; reason: string }> ];
  model: { candidate_count: number; families: string[] };
  quality: { promotion_required: boolean };
  backtest: { available: boolean; model: string };
};

test('signal status projects real recorded candidate and backtest reports as research-only', (t: any) => {
  const reportRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-executor-signals-'));
  t.after(() => fs.rmSync(reportRoot, { recursive: true, force: true }));
  const modelReportPath = path.join(reportRoot, 'model.json');
  const backtestReportPath = path.join(reportRoot, 'backtest.json');
  const generatedAt = '2026-11-12T10:00:00.000Z';
  fs.writeFileSync(modelReportPath, JSON.stringify({
    generated_at: generatedAt,
    source_mode: 'test_fixture',
    data_quality_ok: true,
    threshold: 0.55,
    winner: 'fixture-tree',
    candidate_count: 1,
    families: ['trees'],
    per_symbol_winners: [{
      symbol: 'AAPL',
      winner: 'fixture-tree',
      candidates: [{ model: 'fixture-tree', family: 'trees', status: 'trained', trained: true, decision_ready: true, expectancy: 0.02, total_return: 0.1, hit_rate: 0.7, trades: 10, sharpe_like: 0.8 }],
    }],
  }));
  fs.writeFileSync(backtestReportPath, JSON.stringify({
    generated_at: generatedAt,
    source_mode: 'test_fixture',
    data_quality_ok: true,
    model: 'fixture-tree',
    metrics: { trades: 10, net_return: 0.1, max_drawdown: 0.02, sharpe_ratio: 1.2, hit_rate: 0.7, expectancy: 0.02 },
  }));

  const payload = signalStatus({ model_report: modelReportPath, backtest_report: backtestReportPath }, { now: Date.parse(generatedAt) }) as unknown as SignalPayload;
  assert.equal(payload.type, 'signal_status');
  assert.equal(payload.source, 'model_comparison');
  assert.ok(Array.isArray(payload.signals));
  assert.ok(payload.signals.length > 0);
  assert.ok(payload.model.candidate_count >= payload.signals.length);
  assert.ok(payload.model.families.includes('trees'));
  assert.equal(payload.quality.promotion_required, true);
  assert.equal(payload.backtest.available, true);
  assert.equal(typeof payload.backtest.model, 'string');
  assert.ok(payload.backtest.model.length > 0);
  assert.equal(payload.signals[0].active, true);
  assert.equal(payload.signals[0].promoted, false);
});

test('signal status expires old reports and blocks paths outside allowed roots', (t: any) => {
  const reportRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-executor-signals-stale-'));
  t.after(() => fs.rmSync(reportRoot, { recursive: true, force: true }));
  const modelReportPath = path.join(reportRoot, 'model.json');
  const backtestReportPath = path.join(reportRoot, 'backtest.json');
  fs.writeFileSync(modelReportPath, JSON.stringify({ generated_at: '2020-01-01T00:00:00.000Z', data_quality_ok: true, per_symbol_winners: [{ symbol: 'AAPL', candidates: [{ model: 'm', trained: true, decision_ready: true, expectancy: 0.2 }] }] }));
  fs.writeFileSync(backtestReportPath, JSON.stringify({ data_quality_ok: true }));
  const stale = signalStatus({ model_report: modelReportPath, backtest_report: backtestReportPath }, { now: Date.parse('2026-11-12T10:00:00.000Z') }) as unknown as SignalPayload;
  assert.equal(stale.signals[0].active, false);
  assert.equal(stale.signals[0].expired, true);
  assert.equal(stale.signals[0].promoted, false);
  assert.equal(stale.signals[0].reason, 'source_report_expired');
  assert.deepEqual(signalStatus({ model_report: '/etc/passwd' }), { ok: false, error: 'Path traversal denied: model_report outside allowed roots' });
});

test('signal status cache distinguishes freshness limits without a fixed clock', (t: any) => {
  const reportRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-freshness-cache-'));
  t.after(() => fs.rmSync(reportRoot, { recursive: true, force: true }));
  const modelReportPath = path.join(reportRoot, 'model.json');
  const backtestReportPath = path.join(reportRoot, 'backtest.json');
  fs.writeFileSync(modelReportPath, JSON.stringify({
    generated_at: new Date(Date.now() - 60_000).toISOString(),
    data_quality_ok: true,
    per_symbol_winners: [{ symbol: 'AAPL', candidates: [{ model: 'm', trained: true, decision_ready: true, expectancy: 0.2 }] }],
  }));
  fs.writeFileSync(backtestReportPath, JSON.stringify({ data_quality_ok: true }));
  const query = { model_report: modelReportPath, backtest_report: backtestReportPath };
  const fresh = signalStatus(query, { reportMaxAgeMs: 3_600_000 }) as unknown as SignalPayload;
  const stale = signalStatus(query, { reportMaxAgeMs: 1_000 }) as unknown as SignalPayload;
  assert.equal(fresh.signals[0].expired, false);
  assert.equal(stale.signals[0].expired, true);
  assert.equal(stale.signals[0].active, false);
});

test('signal status cache does not keep a signal active past report expiry', (t: any) => {
  const reportRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-expiry-cache-'));
  t.after(() => fs.rmSync(reportRoot, { recursive: true, force: true }));
  const modelReportPath = path.join(reportRoot, 'model.json');
  const backtestReportPath = path.join(reportRoot, 'backtest.json');
  const start = Date.parse('2026-01-01T00:00:00.000Z');
  fs.writeFileSync(modelReportPath, JSON.stringify({
    generated_at: new Date(start).toISOString(),
    data_quality_ok: true,
    per_symbol_winners: [{ symbol: 'AAPL', candidates: [{ model: 'm', trained: true, decision_ready: true, expectancy: 0.2 }] }],
  }));
  fs.writeFileSync(backtestReportPath, JSON.stringify({ data_quality_ok: true }));
  const originalNow = Date.now;
  let now = start + 999;
  Date.now = () => now;
  try {
    const query = { model_report: modelReportPath, backtest_report: backtestReportPath };
    const fresh = signalStatus(query, { reportMaxAgeMs: 1000 }) as unknown as SignalPayload;
    assert.equal(fresh.signals[0].expired, false);
    now = start + 1000;
    const boundary = signalStatus(query, { reportMaxAgeMs: 1000 }) as unknown as SignalPayload;
    assert.equal(boundary.signals[0].expired, false);
    now = start + 1001;
    const stale = signalStatus(query, { reportMaxAgeMs: 1000 }) as unknown as SignalPayload;
    assert.equal(stale.signals[0].expired, true);
    assert.equal(stale.signals[0].active, false);
  } finally {
    Date.now = originalNow;
  }
});

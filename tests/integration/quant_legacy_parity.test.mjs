import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HARNESS_PATH = path.join(REPO_ROOT, 'backend/scripts/ops/quant_research_harness.ts');

// Legacy main:tools/agent/quant_research_harness.js gate & ledger contract
const LEGACY_GATES = Object.freeze({
  min_trades: 30,
  min_sharpe: 1.0,
  max_drawdown: 0.15,
  min_win_rate: 0.4,
});

function evaluateLegacyGates(evaluation, gates = LEGACY_GATES) {
  const trades = Number(evaluation.trades ?? evaluation.trade_count ?? 0);
  const sharpe = Number(evaluation.sharpe_ratio ?? 0);
  const maxDd = Number(evaluation.max_drawdown ?? 1.0);
  const winRate = Number(evaluation.win_rate ?? 0);
  const failed = [];
  if (trades < gates.min_trades) failed.push(`trades (${trades}) < ${gates.min_trades}`);
  if (sharpe < gates.min_sharpe) failed.push(`sharpe (${sharpe.toFixed(2)}) < ${gates.min_sharpe.toFixed(2)}`);
  if (maxDd > gates.max_drawdown) failed.push(`max_dd (${(maxDd * 100).toFixed(1)}%) > ${(gates.max_drawdown * 100).toFixed(1)}%`);
  if (winRate < gates.min_win_rate) failed.push(`win_rate (${(winRate * 100).toFixed(1)}%) < ${(gates.min_win_rate * 100).toFixed(1)}%`);
  return { status: failed.length === 0 ? 'PASS' : 'REJECT', failedGates: failed };
}

test('legacy quant gates, staged YAML, and ledger schema vs current quant_research_harness.ts on identical recorded inputs', async () => {
  const harness = await import(HARNESS_PATH);
  const { DEFAULT_GATES, evaluateGates } = harness;

  // 1. Threshold parity: default floors match legacy main
  assert.equal(DEFAULT_GATES.minTrades, LEGACY_GATES.min_trades);
  assert.equal(DEFAULT_GATES.minSharpe, LEGACY_GATES.min_sharpe);
  assert.equal(DEFAULT_GATES.maxDrawdown, LEGACY_GATES.max_drawdown);
  assert.equal(DEFAULT_GATES.minWinRate, LEGACY_GATES.min_win_rate);

  // 2. Acceptance / rejection parity on identical evaluation metrics
  const passingEval = { trades: 42, sharpe_ratio: 1.45, max_drawdown: 0.11, win_rate: 0.52 };
  const failingEval = { trades: 18, sharpe_ratio: 0.65, max_drawdown: 0.22, win_rate: 0.35 };
  assert.equal(evaluateGates(passingEval).status, evaluateLegacyGates(passingEval).status);
  assert.equal(evaluateGates(failingEval).status, evaluateLegacyGates(failingEval).status);
  assert.equal(evaluateGates(failingEval).failed.length, evaluateLegacyGates(failingEval).failedGates.length);

  // 3. Run current harness on recorded data into an isolated tmpfs ledger (no production ledger)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-parity-'));
  const tmpLedger = path.join(tmpDir, 'RESEARCH_LEDGER.jsonl');
  const automatedDir = path.join(REPO_ROOT, 'configs', 'strategies', 'automated');
  const beforeYamls = fs.existsSync(automatedDir) ? fs.readdirSync(automatedDir) : [];

  try {
    const stdout = execFileSync(
      process.execPath,
      [HARNESS_PATH, '--once', '--archetype', 'atr_volatility_breakout', '--universe', 'BTCUSDT', '--json', '--ledger', tmpLedger],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 },
    );
    const payload = JSON.parse(stdout);
    assert.equal(payload.ok, true);
    const records = payload.records;
    assert.equal(records.length, 1);
    const currentRec = records[0];

    // Verify tmp ledger was appended with exact record
    const lines = fs.readFileSync(tmpLedger, 'utf8').trim().split('\n');
    assert.equal(lines.length, 1);
    assert.deepEqual(JSON.parse(lines[0]), currentRec);

    // 4. Concrete mismatches vs legacy main schema & YAML staging
    const legacyRequiredKeys = [
      'timestamp', 'cycle', 'checksum', 'name', 'archetype', 'family',
      'timeframe', 'universe', 'trades', 'sharpe', 'max_dd', 'win_rate',
      'status', 'failed_gates', 'yaml_path',
    ];
    const missingLegacyKeys = legacyRequiredKeys.filter((k) => !(k in currentRec));
    assert.deepEqual(
      missingLegacyKeys,
      ['timestamp', 'cycle', 'name', 'family', 'universe', 'sharpe', 'max_dd', 'yaml_path'],
      'Documented ledger schema drift vs main:tools/agent/quant_research_harness.js',
    );

    const afterYamls = fs.existsSync(automatedDir) ? fs.readdirSync(automatedDir) : [];
    assert.deepEqual(afterYamls, beforeYamls, 'Current harness does not stage or mutate configs/strategies/automated/');

    console.log(JSON.stringify({
      thresholds_match: true,
      passing_verdict: evaluateGates(passingEval).status,
      failing_verdict: evaluateGates(failingEval).status,
      recorded_run_status: currentRec.status,
      recorded_run_trades: currentRec.trades,
      missing_legacy_ledger_keys: missingLegacyKeys,
      current_ledger_keys: Object.keys(currentRec),
      staged_yaml_count_delta: afterYamls.length - beforeYamls.length,
    }));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

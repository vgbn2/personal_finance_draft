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
const { computeSpecChecksum } = require(path.join(REPO_ROOT, 'backend/research/strategies/interval_discovery.ts'));
const { inspectStrategyFile, isLiveEligibleStrategy } = require(path.join(REPO_ROOT, 'frontend/cli/commands/strategies/strategy.ts'));

const LEGACY_GATES = Object.freeze({
  min_trades: 30,
  min_sharpe: 1.0,
  max_drawdown: 0.15,
  min_win_rate: 0.4,
});

function readLegacyLedgerRecord(record) {
  return {
    timestamp: record.timestamp,
    cycle: record.cycle,
    checksum: record.checksum,
    name: record.name,
    family: record.family,
    archetype: record.archetype,
    timeframe: record.timeframe,
    universe: record.universe,
    trades: record.trades,
    sharpe: record.sharpe,
    max_dd: record.max_dd,
    win_rate: record.win_rate,
    status: record.status,
    failed_gates: record.failed_gates,
    yaml_path: record.yaml_path,
    rationale: record.rationale,
  };
}

test('quant harness positive contracts: configurable gates, non-finite/checksum fail-closed, staged YAML (non-live), and append-only legacy ledger', async () => {
  const harness = await import(HARNESS_PATH);
  const { DEFAULT_GATES, evaluateGates } = harness;

  // 1. Default thresholds match legacy main
  assert.equal(DEFAULT_GATES.minTrades, LEGACY_GATES.min_trades);
  assert.equal(DEFAULT_GATES.minSharpe, LEGACY_GATES.min_sharpe);
  assert.equal(DEFAULT_GATES.maxDrawdown, LEGACY_GATES.max_drawdown);
  assert.equal(DEFAULT_GATES.minWinRate, LEGACY_GATES.min_win_rate);

  // 2. Positive PASS, REJECT, non-finite, and checksum mismatch gates
  const validSpec = { name: 'parity_probe', archetype: 'orderflow_depth', timeframe: '15m', universe: ['BTCUSDT'] };
  validSpec.checksum = computeSpecChecksum(validSpec);
  const passEval = { trades: 42, sharpe_ratio: 1.45, max_drawdown: 0.11, win_rate: 0.52 };
  assert.equal(evaluateGates(passEval, DEFAULT_GATES, validSpec).status, 'PASS');

  const rejectEval = { trades: 18, sharpe_ratio: 0.65, max_drawdown: 0.22, win_rate: 0.35 };
  const rejectVerdict = evaluateGates(rejectEval, DEFAULT_GATES, validSpec);
  assert.equal(rejectVerdict.status, 'REJECT');
  assert.equal(rejectVerdict.failed.length, 4);

  // Non-finite metrics must fail closed
  for (const badEval of [
    { trades: NaN, sharpe_ratio: 1.5, max_drawdown: 0.1, win_rate: 0.5 },
    { trades: 40, sharpe_ratio: Infinity, max_drawdown: 0.1, win_rate: 0.5 },
    { trades: 40, sharpe_ratio: 1.5, max_drawdown: NaN, win_rate: 0.5 },
    { trades: 40, sharpe_ratio: 1.5, max_drawdown: 0.1, win_rate: -Infinity },
  ]) {
    assert.equal(evaluateGates(badEval, DEFAULT_GATES, validSpec).status, 'REJECT');
  }

  // Checksum mismatch must fail closed
  const tamperedSpec = { ...validSpec, checksum: '0'.repeat(64) };
  const checksumVerdict = evaluateGates(passEval, DEFAULT_GATES, tamperedSpec);
  assert.equal(checksumVerdict.status, 'REJECT');
  assert.ok(checksumVerdict.failed.some((f) => f.startsWith('checksum_mismatch:')));

  // 3. End-to-end recorded runs with temp ledger (pre-seeded prefix), temp candidatesDir, and temp yamlDir
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-parity-'));
  const tmpLedger = path.join(tmpDir, 'RESEARCH_LEDGER.jsonl');
  const tmpCandidates = path.join(tmpDir, 'candidates');
  const tmpYamlDir = path.join(tmpDir, 'automated');
  const existingPrefix = JSON.stringify({
    timestamp: '2026-11-01T00:00:00.000Z',
    cycle: 0,
    checksum: 'seed',
    name: 'legacy_seed_entry',
    status: 'PASS',
  }) + '\n';
  fs.writeFileSync(tmpLedger, existingPrefix, 'utf8');

  try {
    // 3a. REJECT run on recorded input: no YAML staged, yaml_path=null
    const rejectStdout = execFileSync(
      process.execPath,
      [
        HARNESS_PATH, '--once', '--archetype', 'atr_volatility_breakout', '--universe', 'BTCUSDT',
        '--json', '--ledger', tmpLedger, '--candidates-dir', tmpCandidates, '--yaml-dir', tmpYamlDir,
        '--rationale', 'parity-reject-probe',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 },
    );
    const rejectRec = JSON.parse(rejectStdout).records[0];
    assert.equal(rejectRec.status, 'REJECT');
    assert.equal(rejectRec.yaml_path, null);
    assert.equal(rejectRec.rationale, 'parity-reject-probe');
    assert.equal(fs.existsSync(tmpYamlDir) ? fs.readdirSync(tmpYamlDir).length : 0, 0);

    // 3b. PASS run on identical recorded input with configurable gates: YAML staged, non-live eligible
    const passStdout = execFileSync(
      process.execPath,
      [
        HARNESS_PATH, '--once', '--archetype', 'atr_volatility_breakout', '--universe', 'BTCUSDT',
        '--min-sharpe', '-10', '--max-drawdown', '0.15', '--min-trades', '30', '--min-win-rate', '0.35',
        '--json', '--ledger', tmpLedger, '--candidates-dir', tmpCandidates, '--yaml-dir', tmpYamlDir,
        '--rationale', 'parity-pass-probe',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 },
    );
    const passRec = JSON.parse(passStdout).records[0];
    assert.equal(passRec.status, 'PASS');
    assert.ok(passRec.yaml_path && passRec.yaml_path.endsWith('.yaml'), 'PASS must stage YAML and record yaml_path');
    const stagedYamlFiles = fs.readdirSync(tmpYamlDir).filter((f) => f.endsWith('.yaml'));
    assert.equal(stagedYamlFiles.length, 1);
    assert.equal(fs.readdirSync(tmpCandidates).filter((f) => f.endsWith('.json')).length, 1);

    // Research PASS staged YAML must NOT become live-eligible automatically
    const stagedYamlAbs = path.join(tmpYamlDir, stagedYamlFiles[0]);
    const parsedStaged = inspectStrategyFile(stagedYamlAbs, { repoRoot: REPO_ROOT });
    assert.equal(isLiveEligibleStrategy(parsedStaged).eligible, false);

    const ledgerText = fs.readFileSync(tmpLedger, 'utf8');
    assert.ok(ledgerText.startsWith(existingPrefix), 'Existing ledger prefix must remain byte-for-byte unchanged');

    // 3c. PASS -> REJECT transition for the SAME checksum under stricter gates:
    //     - unrelated candidate/YAML untouched
    //     - stale YAML from PASS is purged
    //     - candidate JSON marked rejected_candidate with yaml_path=null
    //     - prior ledger bytes retained byte-for-byte
    const unrelatedYaml = path.join(tmpYamlDir, 'auto_unrelated_keep.yaml');
    const unrelatedCand = path.join(tmpCandidates, 'unrelated_checksum.json');
    fs.writeFileSync(unrelatedYaml, 'name: auto_unrelated_keep\nstatus: active\n', 'utf8');
    fs.writeFileSync(unrelatedCand, JSON.stringify({ checksum: 'unrelated_checksum', status: 'staged_candidate' }), 'utf8');

    const ledgerBeforeStrictReject = ledgerText;
    const strictRejectStdout = execFileSync(
      process.execPath,
      [
        HARNESS_PATH, '--once', '--archetype', 'atr_volatility_breakout', '--universe', 'BTCUSDT',
        '--min-sharpe', '1.0', '--engine', 'cpp_native', '--no-ai',
        '--json', '--ledger', tmpLedger, '--candidates-dir', tmpCandidates, '--yaml-dir', tmpYamlDir,
      ],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000 },
    );
    const strictRejectRec = JSON.parse(strictRejectStdout).records[0];
    assert.equal(strictRejectRec.checksum, passRec.checksum, 'Strict reject must target the exact same candidate checksum');
    assert.equal(strictRejectRec.status, 'REJECT');
    assert.equal(strictRejectRec.yaml_path, null);
    assert.ok('model' in strictRejectRec && 'tokens_used' in strictRejectRec);

    // Stale YAML from PASS is gone; unrelated YAML & candidate remain untouched
    assert.equal(fs.existsSync(stagedYamlAbs), false, 'Stale published YAML must be purged on PASS->REJECT');
    assert.equal(fs.existsSync(unrelatedYaml), true, 'Unrelated YAML must remain untouched');
    assert.equal(fs.existsSync(unrelatedCand), true, 'Unrelated candidate JSON must remain untouched');
    const updatedCand = JSON.parse(fs.readFileSync(path.join(tmpCandidates, `${passRec.checksum}.json`), 'utf8'));
    assert.equal(updatedCand.status, 'rejected_candidate');
    assert.equal(updatedCand.yaml_path, null);

    // Unsupported --engine mode must fail closed
    assert.throws(
      () => execFileSync(process.execPath, [HARNESS_PATH, '--once', '--engine', 'js_fallback', '--dry-run'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        stdio: 'pipe',
      }),
      /Unsupported engine mode/,
    );

    const finalLedgerText = fs.readFileSync(tmpLedger, 'utf8');
    assert.ok(finalLedgerText.startsWith(ledgerBeforeStrictReject), 'Prior ledger bytes must remain byte-for-byte unchanged');
    const ledgerLines = finalLedgerText.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(ledgerLines.length, 4);
    for (const rec of ledgerLines.slice(1)) {
      const legacyView = readLegacyLedgerRecord(rec);
      assert.ok(typeof legacyView.timestamp === 'string' && legacyView.timestamp.length > 0);
      assert.ok(typeof legacyView.name === 'string' && legacyView.name.length > 0);
      assert.ok(typeof legacyView.sharpe === 'number' && Number.isFinite(legacyView.sharpe));
      assert.ok(typeof legacyView.max_dd === 'number' && Number.isFinite(legacyView.max_dd));
      assert.ok(Array.isArray(legacyView.universe));
    }

    console.log(JSON.stringify({
      reject_status: rejectRec.status,
      reject_yaml_path: rejectRec.yaml_path,
      pass_status: passRec.status,
      pass_yaml_path: passRec.yaml_path,
      pass_to_reject_same_checksum: strictRejectRec.checksum === passRec.checksum,
      stale_yaml_purged: !fs.existsSync(stagedYamlAbs),
      unrelated_untouched: fs.existsSync(unrelatedYaml) && fs.existsSync(unrelatedCand),
      staged_yaml_status: parsedStaged.status,
      staged_yaml_live_eligible: isLiveEligibleStrategy(parsedStaged).eligible,
      ledger_lines: ledgerLines.length,
      prefix_preserved: true,
    }));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

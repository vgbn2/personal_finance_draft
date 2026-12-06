import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CLI_ENTRY = path.join(REPO_ROOT, 'frontend', 'cli', 'sovereign_cli.ts');
const PKG_VERSION = `v${JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version}`;

function stripAnsi(text) {
  return String(text || '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').trim();
}

function runCli(args, extraEnv = {}) {
  const res = spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      LIVE_TRADING: 'false',
      SOVEREIGN_EXECUTION_AUTHORIZED: 'false',
      ...extraEnv,
    },
    encoding: 'utf8',
    timeout: 30000,
  });
  return res;
}

test('CLI parity: update --check succeeds offline and mutating update fails closed', () => {
  const checkRes = runCli(['update', '--check', '--json']);
  assert.equal(checkRes.status, 0, `update --check failed: ${checkRes.stderr}`);
  const checkPayload = JSON.parse(stripAnsi(checkRes.stdout));
  assert.equal(checkPayload.ok, true);
  assert.equal(checkPayload.command, 'update');
  assert.equal(checkPayload.check_only, true);
  assert.equal(checkPayload.host_mutation, false);
  assert.equal(checkPayload.current_version, PKG_VERSION);
  assert.match(checkPayload.image_ref, /^ghcr\.io\//);
  assert.ok(['dev', 'ct'].includes(checkPayload.mode));

  const mutateRes = runCli(['update', '--json']);
  assert.equal(mutateRes.status, 1);
  const mutatePayload = JSON.parse(stripAnsi(mutateRes.stdout));
  assert.equal(mutatePayload.ok, false);
  assert.equal(mutatePayload.host_mutation, false);
  assert.match(mutatePayload.error, /disabled in-CLI/i);
});

test('CLI parity: setup --doctor and status deep doctor inspect disposable storage offline', () => {
  const tmpStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-doctor-storage-'));
  try {
    const tsDir = path.join(tmpStorage, 'ts');
    const cacheDir = path.join(tmpStorage, 'cache');
    fs.mkdirSync(tsDir, { recursive: true });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(tsDir, 'SPY_1d.bin'), Buffer.alloc(64, 1));
    fs.writeFileSync(path.join(cacheDir, 'sample.json'), JSON.stringify({ ok: true }));

    const doctorRes = runCli(['setup', '--doctor', '--no-network', '--json'], {
      SOVEREIGN_STORAGE_DATA_DIR: tmpStorage,
    });
    assert.equal(doctorRes.status, 0, `setup --doctor failed: ${doctorRes.stderr}`);
    const doctorPayload = JSON.parse(stripAnsi(doctorRes.stdout));
    assert.equal(doctorPayload.ok, true);
    assert.equal(doctorPayload.deep, true);
    assert.equal(doctorPayload.no_network, true);
    assert.equal(doctorPayload.verdict, 'HEALTHY');
    assert.equal(doctorPayload.storage.active_storage_format, 'binary_ts');
    assert.equal(doctorPayload.storage.binary_ts.file_count, 1);
    assert.equal(doctorPayload.storage.json_cache.file_count, 1);
    assert.equal(doctorPayload.storage.anti_oom_gate.passed, true);
    assert.equal(typeof doctorPayload.backend_engine.active_engine, 'string');

    const statusRes = runCli(['status', '--json'], {
      SOVEREIGN_STORAGE_DATA_DIR: tmpStorage,
    });
    const statusPayload = JSON.parse(stripAnsi(statusRes.stdout));
    assert.ok(statusPayload.doctor, 'status --json must populate doctor summary');
    assert.equal(statusPayload.doctor.storage_mode, 'binary_ts');
    assert.equal(statusPayload.doctor.ts_files, 1);
    assert.equal(statusPayload.doctor.json_cache_files, 1);
    assert.equal(statusPayload.doctor.anti_oom, 'PASS');
  } finally {
    fs.rmSync(tmpStorage, { recursive: true, force: true });
  }
});

test('CLI parity: backfill --20-years --dry-run builds a 7300-day plan without network or disk writes', () => {
  const res = runCli(['backfill', '--20-years', '--symbol', 'SPY', '--dry-run', '--json']);
  assert.equal(res.status, 0, `backfill --20-years --dry-run failed: ${res.stderr}`);
  const payload = JSON.parse(stripAnsi(res.stdout));
  assert.equal(payload.ok, true);
  assert.equal(payload.dry_run, true);
  assert.equal(payload.symbol, 'SPY');
  assert.equal(payload.timeframe, '1d');
  assert.equal(payload.provider, 'yahoo');
  assert.equal(payload.days, 7300);
  assert.equal(payload.dry_run_plan.requested_days, 7300);
  assert.ok(payload.dry_run_plan.planned_fetches >= 1);
});

test('CLI parity: strategy explore --once evaluates candidate and appends only to disposable ledger', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-explore-'));
  try {
    const ledgerPath = path.join(tmpDir, 'RESEARCH_LEDGER.jsonl');
    const candidatesDir = path.join(tmpDir, 'candidates');
    const yamlDir = path.join(tmpDir, 'automated');
    const res = runCli([
      'strategy',
      'explore',
      '--once',
      '--universe',
      'BTCUSDT',
      '--ledger',
      ledgerPath,
      '--candidates-dir',
      candidatesDir,
      '--yaml-dir',
      yamlDir,
      '--json',
    ]);
    assert.equal(res.status, 0, `strategy explore --once failed: ${res.stderr}`);
    const entry = JSON.parse(stripAnsi(res.stdout));
    assert.ok(entry.checksum && typeof entry.checksum === 'string');
    assert.ok(entry.strategy_name && typeof entry.strategy_name === 'string');
    assert.ok(['PASS', 'REJECT'].includes(entry.status));
    assert.equal(typeof entry.trades, 'number');
    assert.equal(typeof entry.sharpe_ratio, 'number');

    assert.equal(fs.existsSync(ledgerPath), true);
    const lines = fs.readFileSync(ledgerPath, 'utf8').trim().split(/\r?\n/);
    assert.equal(lines.length, 1);
    const recorded = JSON.parse(lines[0]);
    assert.equal(recorded.checksum, entry.checksum);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

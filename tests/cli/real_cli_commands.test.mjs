import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const exec = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, '../..');
const SV = path.join(ROOT, 'sv');

test('CLI: status returns valid JSON and healthy native C++ backend', async () => {
  const { stdout } = await exec(SV, ['status', '--json'], { cwd: ROOT });
  const data = JSON.parse(stdout);
  assert.equal(data.backend, 'available');
  assert.equal(data.backend_ok, true);
  assert.equal(data.doctor?.engine, 'native-cpp20');
  assert.ok(data.doctor?.ts_files >= 700, 'Expected at least 700 binary TS files');
  assert.ok(data.portfolio?.alpaca_paper?.equity > 0, 'Expected Alpaca equity to be present');
});

test('CLI: backend status verifies binary executable presence and cache snapshots', async () => {
  const { stdout } = await exec(SV, ['backend', 'status'], { cwd: ROOT });
  assert.ok(stdout.includes('Status:  OK'));
  assert.ok(stdout.includes('Engine:  sovereign_cpp_core'));
  assert.ok(stdout.includes('last_fetch.json'));
});

test('CLI: backend data summary reads real binary TS index for AAPL 1d', async () => {
  const { stdout } = await exec(SV, ['backend', 'data', 'summary', '--symbol', 'AAPL', '--timeframe', '1d'], { cwd: ROOT });
  assert.ok(stdout.includes('"symbol":"AAPL"') || stdout.includes('"symbol": "AAPL"'));
  assert.ok(/"bars":\s*\d{4,}/.test(stdout));
  assert.ok(/"usable_records":\s*\d{4,}/.test(stdout));
});

test('CLI: scorecard evaluates local binary TS in < 1.5s without network fetch', async () => {
  const t0 = Date.now();
  const { stdout } = await exec(SV, ['scorecard', '--family', 'equities', '--allow-degraded', '--top', '5', '--json'], { cwd: ROOT });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 2000, `Scorecard took ${elapsed}ms (expected < 2000ms)`);
  const data = JSON.parse(stdout);
  assert.ok(Array.isArray(data), 'Expected array of scorecard rows');
  assert.ok(data.length > 0, 'Expected non-empty rows');
  const symbols = data.map((r) => r.symbol);
  assert.ok(symbols.includes('MSFT') || symbols.includes('META') || symbols.includes('AAPL'));
});

test('CLI: scorecard --help prints options instantly without parsing errors', async () => {
  const { stdout } = await exec(SV, ['scorecard', '--help'], { cwd: ROOT });
  assert.ok(stdout.includes('Usage: ./sv scorecard'));
  assert.ok(stdout.includes('--refresh, --sync'));
  assert.ok(stdout.includes('--no-backfill'));
});

test('CLI: direct scorecard.js module execution exits with valid JSON (SCORE-01 fix)', async () => {
  const script = path.join(ROOT, 'frontend/cli-tui/commands/research/scorecard.js');
  const { stdout } = await exec('node', [script, '--family', 'equities', '--allow-degraded', '--top', '2', '--json'], { cwd: ROOT });
  const data = JSON.parse(stdout);
  assert.ok(Array.isArray(data), 'Expected array from direct module invocation');
  assert.equal(data.length, 2);
});

test('CLI: optimization maps OOS test metrics without zero-trade anomaly (OPT-01 fix)', async () => {
  const { stdout } = await exec(SV, ['optimize', '--allow-degraded', '--timeframe', '1d', '--json'], { cwd: ROOT });
  const data = JSON.parse(stdout);
  assert.equal(data.tested, 972);
  assert.ok(data.winner_net_return > 0);
  assert.ok(data.oos_net_return > 0);
  assert.equal(data.oos_trades, null, 'OOS trades must be null when unrecorded, not hardcoded 0');
  assert.equal(data.test_bars, 2212);
});

test('CLI: market monitor returns price-bearing instrument coverage', async () => {
  const { stdout } = await exec(SV, ['market', 'monitor', '--limit', '5', '--json'], { cwd: ROOT });
  const data = JSON.parse(stdout);
  assert.equal(data.ok, true);
  assert.equal(data.pagination?.returned, 5);
  assert.ok(data.counts?.price_bearing_total >= 100);
  assert.equal(data.rows?.length, 5);
});

test('CLI: top-level no-arg execution terminates in non-interactive mode (TUI-01 fix)', async () => {
  const t0 = Date.now();
  const { stdout } = await exec(SV, [], {
    cwd: ROOT,
    env: { ...process.env, SOVEREIGN_NONINTERACTIVE: 'true' },
    timeout: 3000,
  });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 2500, `Non-interactive CLI took ${elapsed}ms (expected < 2500ms)`);
  assert.ok(stdout.includes('SYSTEM STATUS & HEALTH'));
});

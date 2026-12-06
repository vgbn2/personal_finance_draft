const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { findBackendBinary } = require('../../../../backend/services/runtime/paths.ts');

const binary = process.env.FINANCE_APPLICATION_PATH || findBackendBinary();
assert.ok(binary, 'FINANCE_APPLICATION_PATH must identify the built sovereign_wealth executable');
assert.ok(fs.existsSync(binary), `native application binary not found: ${binary}`);

function run(args: string[]): Record<string, unknown> {
  return JSON.parse(execFileSync(binary!, args, { encoding: 'utf8' })) as Record<string, unknown>;
}

test('native application dispatcher serves status and statistics through the real executable', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-native-cli-'));
  try {
    const snapshot = path.join(temp, 'snapshot.json');
    const quality = path.join(temp, 'quality.json');
    fs.writeFileSync(snapshot, '{}');
    const status = run(['status', '--snapshot', snapshot, '--quality', quality, '--json']);
    assert.equal(status.type, 'backend_status');
    assert.equal(status.ok, true);
    assert.equal((status.snapshot as Record<string, unknown>).exists, true);
    assert.equal((status.quality_report as Record<string, unknown>).exists, false);

    const stats = run(['stats', '--equity', '100,110,105,120,90,95,130', '--json']);
    assert.equal(stats.type, 'backend_stats');
    assert.equal(stats.ok, true);
    assert.equal(stats.observations, 7);
    assert.equal(typeof stats.cumulative_return, 'number');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('native data dispatcher reads real OHLCV records from a temporary snapshot', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-native-data-'));
  try {
    const input = path.join(temp, 'snapshot.json');
    fs.writeFileSync(input, JSON.stringify({ sources: [
      { family: 'equities', symbol: 'TEST', timeframe: '1d', timestamp: '2025-01-01T00:00:00.000Z', open: 10, high: 12, low: 9, close: 11, volume: 4 },
      { family: 'equities', symbol: 'TEST', timeframe: '1d', timestamp: '2025-01-02T00:00:00.000Z', open: 11, high: 13, low: 10, close: 12, volume: 5 },
    ] }));
    const summary = run(['data', 'summary', '--symbol', 'TEST', '--timeframe', '1d', '--input', input, '--json']);
    assert.equal(summary.type, 'market_data_summary');
    assert.equal(summary.ok, true);
    assert.deepEqual(summary.summary, {
      symbol: 'TEST', timeframe: '1d', bars: 2, first_close: 11, last_close: 12,
      min_close: 11, max_close: 12, total_volume: 9,
    });
    assert.equal((summary.quality as Record<string, unknown>).accepted_records, 2);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('native dispatcher rejects non-finite user-supplied statistics input', () => {
  assert.throws(() => run(['stats', '--equity', '1,NaN,3', '--json']), (error: unknown) => {
    return error instanceof Error && 'status' in error && error.status === 1;
  });
});

const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  readSnapshot,
  validateSnapshot,
  writeJson,
  writePartitionedSnapshot,
  capSnapshotForJson,
  mergeSnapshots,
  } = require('../../../../../backend/research/contracts/analysis/validation.ts');

function tempDirectory(): string {
  const root = os.tmpdir();
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(path.join(root, 'market-validation-'));
}

test('validation reports preserve OHLCV errors, provenance and historical freshness behavior', () => {
  const result = validateSnapshot({
    mode: 'provider_history',
    fetched_at: '2026-10-01T00:00:00.000Z',
    sources: [
      { family: 'crypto', provider: 'binance', symbol: 'BTCUSDT', timeframe: '1m', timestamp: '2026-06-01T00:00:00.000Z', open: 2, high: 1, low: 0, close: 1, volume: 1 },
      { family: 'crypto', provider: 'binance', symbol: 'ETHUSDT', timeframe: '1m', timestamp: '2026-06-01T00:00:00.000Z', source: 'synthetic', open: 1, high: 2, low: 0, close: 1, volume: 1 },
    ],
  });
  assert.equal(result.report.ok, false);
  assert.equal(result.report.reject_stale, false);
  assert.equal(result.report.counts.error, 2);
  assert.deepEqual(result.report.issues.map(({ code }: Record<string, any>) => code), ['bad_ohlc_ordering', 'stale_record', 'synthetic_lower_timeframe', 'stale_record']);
  assert.equal(result.report.usable_records, 0);
});

test('JSON and family-partition snapshots round-trip records and retain source behavior', () => {
  const directory = tempDirectory();
  try {
    const now = Date.parse('2026-10-01T00:00:00Z');
    const snapshot: Record<string, any> = {
      mode: 'backtest_history', fetched_at: new Date(now).toISOString(),
      sources: [
        { family: 'crypto', provider: 'binance', symbol: 'BTCUSDT', timeframe: '1m', timestamp: new Date(now - 1000).toISOString(), open: 1, high: 2, low: 1, close: 1.23456, volume: 4 },
        { family: 'equities', provider: 'yahoo', symbol: 'SPY', timeframe: '1d', timestamp: new Date(now - 3 * 86400000).toISOString(), open: 1, high: 2, low: 1, close: 1.23456, volume: 4 },
      ],
      errors: [{ family: 'crypto', message: 'recorded error' }],
      backfill_windows: [{ family: 'crypto', symbol: 'BTCUSDT', timeframe: '1m', days: 7 }],
    };
    const plainPath = path.join(directory, 'plain.json');
    writeJson(plainPath, snapshot);
    assert.deepEqual(readSnapshot(plainPath), snapshot);

    writePartitionedSnapshot(path.join(directory, 'partitions'), snapshot, { now });
    const crypto = readSnapshot(path.join(directory, 'partitions'), { family: 'crypto' });
    assert.equal(crypto?.sources?.length, 1);
    assert.deepEqual(crypto?.errors, snapshot.errors);
    assert.deepEqual(crypto?.backfill_windows, snapshot.backfill_windows);
    const uncapped = capSnapshotForJson(snapshot, { now, retentionRules: { '1m': 0 } });
    assert.equal(uncapped?.sources?.length, 1);
    assert.equal(mergeSnapshots(snapshot, { ...snapshot, sources: [snapshot.sources![0]!] })?.sources?.length, 2);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

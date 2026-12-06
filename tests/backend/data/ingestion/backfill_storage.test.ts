const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { mkdtempSync, rmSync } = require('node:fs');
const { test } = require('node:test');
const { fetchPaginated } = require('../../../../backend/data/ingestion/backfill.ts');
const { readCoverage } = require('../../../../backend/data/storage/coverage.ts');
const { readLatestTsRecord, readTsIndex, writeTsIndex } = require('../../../../backend/data/storage/ts_index_storage.ts');

test('backfill -> canonical SOVT -> coverage -> narrowed backfill -> locked merge retains actual rows', async () => {
  const tsDir = mkdtempSync(path.join(os.tmpdir(), 'finance-backfill-seam-'));
  const day = 86_400_000;
  const end = Date.UTC(2026, 10, 12);
  const calls: Array<{ start: number; end: number }> = [];
  const fetch = async (...args: Array<string | number>) => {
    const start = args[3] as number;
    const stop = args[4] as number;
    calls.push({ start, end: stop });
    const bars = [];
    for (let time = start; time <= stop; time += day) {
      bars.push({ openTime: time, open: 100, high: 110, low: 90, close: 105, volume: 10 });
    }
    return bars;
  };
  const persist = (bars: Awaited<ReturnType<typeof fetchPaginated>>) => writeTsIndex(tsDir, {
    sources: bars.map((bar: Record<string, any>) => ({
      ...bar,
      timestamp: new Date(bar.openTime).toISOString(),
      family: 'crypto',
      provider: 'binance',
      symbol: 'BTCUSDT',
      timeframe: '1d',
    })),
  });
  try {
    persist(await fetchPaginated('BTCUSDT', '1d', 4, 'crypto', fetch, end));
    const coverage = readCoverage(tsDir, 'BTCUSDT', '1d');
    assert.equal(coverage.count, 5);
    assert.equal(coverage.firstBarMs, end - 4 * day);
    assert.equal(coverage.lastBarMs, end);
    const next = await fetchPaginated('BTCUSDT', '1d', 30, 'crypto', fetch, end + day, { tsDir });
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!.start, end - day);
    assert.equal(next.backfillMeta?.gap_aware?.narrowed_to_start_ts, end - day);
    persist(next);
    const records = readTsIndex(tsDir, 'BTCUSDT', '1d');
    assert.equal(records?.length, 6);
    assert.equal(new Set(records!.map((row: Record<string, any>) => row.timestamp)).size, 6);
    assert.equal(readLatestTsRecord(tsDir, 'BTCUSDT', '1d')?.record?.timestamp, new Date(end + day).toISOString());
    assert.equal(readCoverage(tsDir, 'BTCUSDT', '1d').count, 6);
    console.log('backfill 5 bars -> SOVT 5 -> overlap-narrowed 3 -> merged 6 unique; latest advances one day');
  } finally {
    rmSync(tsDir, { recursive: true, force: true });
  }
});

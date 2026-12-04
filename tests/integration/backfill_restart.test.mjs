import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { fetchPaginated } = require('../../backend/data/ingestion/backfill.ts');
const { mergeWriteBin, readLatestTsRecord, readTsIndex } = require('../../backend/data/storage/ts_index_storage.ts');

function scratch(t) {
  const dir = mkdtempSync('/dev/shm/sovereign-backfill-restart-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeBars(startDay, count) {
  const baseMs = Date.parse('2026-01-01T00:00:00.000Z');
  const dayMs = 86_400_000;
  return Array.from({ length: count }, (_, idx) => {
    const day = startDay + idx;
    const ms = baseMs + day * dayMs;
    const price = 100 + day;
    return {
      openTime: ms,
      timestamp: new Date(ms).toISOString(),
      open: price,
      high: price + 2,
      low: price - 1,
      close: price + 0.5,
      volume: 1000 + day * 10,
    };
  });
}

test('backfill restart with overlapping bars merges monotonically with zero duplicates or gaps', async (t) => {
  const tsDir = scratch(t);
  const meta = { symbol: 'AAPL', timeframe: '1d', family: 'equities', provider: 'fixture' };
  const initialBars = makeBars(0, 5);
  const overlapRestartBars = makeBars(3, 5);

  const fetchInitial = async () => initialBars.slice();
  const page1 = await fetchPaginated('AAPL', '1d', 5, 'equities', fetchInitial, Date.parse('2026-01-05T00:00:00.000Z'));
  assert.equal(page1.length, 5);
  mergeWriteBin(tsDir, meta, page1);

  const checkpoint1 = readLatestTsRecord(tsDir, 'AAPL', '1d');
  assert.equal(checkpoint1.record.timestamp, '2026-01-05T00:00:00.000Z');

  const fetchRestart = async () => overlapRestartBars.slice();
  const page2 = await fetchPaginated('AAPL', '1d', 5, 'equities', fetchRestart, Date.parse('2026-01-08T00:00:00.000Z'));
  assert.equal(page2.length, 5);
  mergeWriteBin(tsDir, meta, page2);

  const merged = readTsIndex(tsDir, 'AAPL', '1d');
  assert.equal(merged.length, 8);
  const timestamps = merged.map((bar) => bar.timestamp);
  assert.equal(new Set(timestamps).size, 8);
  assert.deepEqual(
    merged.map((bar) => bar.close),
    [100.5, 101.5, 102.5, 103.5, 104.5, 105.5, 106.5, 107.5],
  );
  const checkpoint2 = readLatestTsRecord(tsDir, 'AAPL', '1d');
  assert.equal(checkpoint2.record.timestamp, '2026-01-08T00:00:00.000Z');
});

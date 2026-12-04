const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  readLatestTsRecord,
  readTsIndex,
  readTsIndexSince,
  tsIndexPath,
  tsWriteLockPath,
  writeTsIndex,
} = require('../../../../backend/data/storage/ts_index_storage.ts');

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ts-index-storage-'));
}

function record(timestamp: string, close: number, provider = 'binance') {
  return {
    symbol: 'BTCUSDT',
    timeframe: '1m',
    family: 'crypto',
    provider,
    timestamp,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume: 10,
  };
}

test('canonical index writes, reads since timestamp, and exposes latest metadata', () => {
  const dir = tempDir();
  try {
    const sources = [
      record('2026-07-01T00:00:00.000Z', 100),
      record('2026-07-01T00:01:00.000Z', 101),
      record('2026-07-01T00:02:00.000Z', 102),
    ];
    writeTsIndex(dir, { sources });
    assert.equal(readTsIndex(dir, 'BTCUSDT', '1m')?.length, 3);
    assert.deepEqual(
      readTsIndexSince(dir, 'BTCUSDT', '1m', Date.parse('2026-07-01T00:01:00.000Z'))?.map((row: Record<string, any>) => row.close),
      [101, 102],
    );
    const latest = readLatestTsRecord(dir, 'BTCUSDT', '1m');
    assert.equal(latest?.record.close, 102);
    assert.equal(latest?.recordCount, 3);
    assert.equal(latest?.sourceMode, 'canonical');
    const paths = tsIndexPath(dir, 'BTCUSDT', '1m');
    assert.equal(fs.readFileSync(paths.bin).toString('ascii', 0, 4), 'SOVT');
    assert.equal(fs.readFileSync(paths.meta, 'utf8').includes('"count":3'), true);
    assert.equal(tsWriteLockPath(dir, 'BTCUSDT', '1m'), `${paths.bin}.write.lock`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('canonical writes preserve higher provider priority on timestamp conflicts', () => {
  const dir = tempDir();
  try {
    writeTsIndex(dir, { sources: [record('2026-07-01T00:00:00.000Z', 100, 'binance')] });
    writeTsIndex(dir, { sources: [record('2026-07-01T00:00:00.000Z', 1, 'yahoo')] });
    assert.equal(readTsIndex(dir, 'BTCUSDT', '1m')?.[0]?.close, 100);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('duplicate canonical tail writes do not change the binary file', () => {
  const dir = tempDir();
  try {
    const item = record('2026-07-01T00:00:00.000Z', 100);
    writeTsIndex(dir, { sources: [item] });
    const bin = tsIndexPath(dir, 'BTCUSDT', '1m').bin;
    const before = fs.readFileSync(bin);
    writeTsIndex(dir, { sources: [item] });
    assert.deepEqual(fs.readFileSync(bin), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

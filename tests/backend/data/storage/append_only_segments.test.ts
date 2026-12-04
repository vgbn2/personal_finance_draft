const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  SegmentIntegrityError,
  appendSegment,
  compactSegments,
  readLatestSegments,
  readManifest,
  readSegments,
  segmentCoverage,
} = require('../../../../backend/data/storage/append_only_segments.ts');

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
    volume: 1,
  };
}

function tempDir(tag: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `segments-${tag}-`));
}

const META = { symbol: 'BTCUSDT', timeframe: '1m', family: 'crypto', provider: 'binance' };

test('append-only segments preserve published bytes and expose merged reads', () => {
  const dir = tempDir('immutable');
  try {
    const first = appendSegment(dir, META, [record('2026-07-01T00:00:00.000Z', 100)]);
    assert.equal(first.appended, true);
    if (!first.appended) return;
    const firstPath = path.join(dir, '.segments', 'BTCUSDT_1m', first.file);
    const firstHash = crypto.createHash('sha256').update(fs.readFileSync(firstPath)).digest('hex');
    appendSegment(dir, META, [record('2026-07-01T00:01:00.000Z', 101)]);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(firstPath)).digest('hex'), firstHash);
    assert.equal(readSegments(dir, 'BTCUSDT', '1m')?.length, 2);
    assert.equal(readSegments(dir, 'BTCUSDT', '1m', Date.parse('2026-07-01T00:01:00Z'))?.length, 1);
    assert.equal(segmentCoverage(dir, 'BTCUSDT', '1m')?.count, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('segment provider precedence retains the higher-priority record on timestamp ties', () => {
  const dir = tempDir('priority');
  try {
    appendSegment(dir, META, [record('2026-07-01T00:00:00.000Z', 100, 'binance')]);
    appendSegment(dir, { ...META, provider: 'yahoo' }, [record('2026-07-01T00:00:00.000Z', 1, 'yahoo')]);
    const rows = readSegments(dir, 'BTCUSDT', '1m');
    assert.equal(rows?.length, 1);
    assert.equal(rows?.[0]?.close, 100);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('active segment corruption and disappearance fail closed', () => {
  const dir = tempDir('integrity');
  try {
    const appended = appendSegment(dir, META, [record('2026-07-01T00:00:00.000Z', 100)]);
    assert.equal(appended.appended, true);
    if (!appended.appended) return;
    const file = path.join(dir, '.segments', 'BTCUSDT_1m', appended.file);
    fs.appendFileSync(file, Buffer.from([0]));
    assert.throws(() => readSegments(dir, 'BTCUSDT', '1m'), SegmentIntegrityError);
    fs.rmSync(file);
    assert.throws(() => segmentCoverage(dir, 'BTCUSDT', '1m'), SegmentIntegrityError);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('compaction advances the manifest and retains prior files for recovery', () => {
  const dir = tempDir('compact');
  try {
    const first = appendSegment(dir, META, [record('2026-07-01T00:00:00.000Z', 100)]);
    assert.equal(first.appended, true);
    if (!first.appended) return;
    appendSegment(dir, META, [record('2026-07-01T00:01:00.000Z', 101)]);
    const result = compactSegments(dir, 'BTCUSDT', '1m');
    assert.equal(result.ok, true);
    assert.equal(readManifest(dir, 'BTCUSDT', '1m')?.segments.length, 1);
    assert.equal(readSegments(dir, 'BTCUSDT', '1m')?.length, 2);
    assert.equal(fs.existsSync(path.join(dir, '.segments', 'BTCUSDT_1m', first.file)), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bounded latest segment read validates checksum and returns the latest record', () => {
  const dir = tempDir('latest');
  try {
    appendSegment(dir, META, [
      record('2026-07-01T00:00:00.000Z', 100),
      record('2026-07-01T00:01:00.000Z', 101),
    ]);
    assert.equal(readLatestSegments(dir, 'BTCUSDT', '1m')?.close, 101);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { readCoverage, isFresh, isGrainSuspect, classifyRecentGrainCadence, grainCadencePolicy } = require('../../../../backend/data/storage/coverage.ts');
const { familyFreshnessThresholdMs } = require('../../../../backend/research/contracts/analysis/validation.ts');
const { appendSegment } = require('../../../../backend/data/storage/append_only_segments.ts');

function fixture(callback: (directory: string) => void) {
  const tempRoot = '/tmp/opencode';
  fs.mkdirSync(tempRoot, { recursive: true });
  const directory = fs.mkdtempSync(path.join(tempRoot, 'coverage-'));
  try { callback(directory); } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

function writeIndex(directory: string, symbol: string, timeframe: string, timestamps: number[]) {
  const safe = symbol.replace(/[^a-zA-Z0-9_]/g, '_');
  const buffer = Buffer.alloc(8 + timestamps.length * 48);
  buffer.write('SOVT', 0, 'ascii');
  buffer.writeUInt32LE(timestamps.length, 4);
  timestamps.forEach((timestamp, index) => buffer.writeDoubleLE(timestamp, 8 + index * 48));
  fs.writeFileSync(path.join(directory, `${safe}_${timeframe}.bin`), buffer);
  fs.writeFileSync(path.join(directory, `${safe}_${timeframe}.meta.json`), JSON.stringify({ provider: 'binance' }));
}

test('coverage reads count and endpoints from real SOVT file, and freshness uses family policy', () => {
  fixture((directory) => {
    const now = Date.parse('2026-10-01T00:00:00Z');
    const times = [now - 120_000, now - 60_000];
    writeIndex(directory, 'BTC/USDT', '1m', times);
    assert.deepEqual(readCoverage(directory, 'BTC/USDT', '1m', now), {
      exists: true, count: 2, lastBarMs: times[1], firstBarMs: times[0], ageMs: 60_000,
      notFoundCheckedMs: null, provider: 'binance', derivedFrom: null,
    });
    assert.deepEqual(isFresh(directory, 'BTC/USDT', '1m', 'crypto', now), {
      fresh: true, reason: 'fresh', ageMs: 60_000, thresholdMs: 7_200_000, count: 2, lastBarMs: times[1],
    });
  });
  assert.equal(familyFreshnessThresholdMs({ family: 'crypto', timeframe: '1m' }), 7_200_000);
  assert.equal(familyFreshnessThresholdMs({ family: 'not-a-family', timeframe: '1m' }), null);
});

test('coverage distinguishes missing, malformed, empty, and dead-symbol metadata', () => {
  fixture((directory) => {
    assert.equal(readCoverage(directory, 'A', '1m').exists, false);
    fs.writeFileSync(path.join(directory, 'A_1m.bin'), 'bad');
    fs.writeFileSync(path.join(directory, 'A_1m.meta.json'), '{}');
    assert.equal(readCoverage(directory, 'A', '1m').exists, false);
    writeIndex(directory, 'B', '1m', []);
    assert.equal(readCoverage(directory, 'B', '1m').count, 0);
    fs.writeFileSync(path.join(directory, 'C_1m.meta.json'), JSON.stringify({ last_checked: Date.parse('2026-09-30T00:00:00Z') }));
    assert.equal(isFresh(directory, 'C', '1m', 'crypto', Date.parse('2026-10-01T00:00:00Z')).reason, 'not_found');
  });
});

test('active segment manifest is canonical over an older binary index', () => {
  fixture((directory) => {
    const oldTimestamp = Date.parse('2026-09-01T00:00:00Z');
    const latestTimestamp = Date.parse('2026-10-01T00:00:00Z');
    writeIndex(directory, 'BTCUSDT', '1m', [oldTimestamp]);
    appendSegment(directory, { symbol: 'BTCUSDT', timeframe: '1m', family: 'crypto', provider: 'binance' }, [{ symbol: 'BTCUSDT', timeframe: '1m', family: 'crypto', provider: 'binance', timestamp: new Date(latestTimestamp).toISOString(), open: 1, high: 2, low: 1, close: 2, volume: 3 }]);
    const coverage = readCoverage(directory, 'BTCUSDT', '1m', latestTimestamp + 60_000);
    assert.equal(coverage.count, 2);
    assert.equal(coverage.firstBarMs, oldTimestamp);
    assert.equal(coverage.lastBarMs, latestTimestamp);
    assert.equal(coverage.ageMs, 60_000);
  });
});

test('grain suspicion and cadence classification preserve policy boundaries', () => {
  assert.equal(isGrainSuspect('5m', 100, 0, 3 * 365 * 86400000).suspect, true);
  assert.equal(isGrainSuspect('1d', 100, 0, 3 * 365 * 86400000).suspect, false);
  assert.equal(classifyRecentGrainCadence('5m', 'crypto', []).reason, 'continuous_market_density_below_floor');
  assert.equal(grainCadencePolicy().recent_sample_size, 512);
});

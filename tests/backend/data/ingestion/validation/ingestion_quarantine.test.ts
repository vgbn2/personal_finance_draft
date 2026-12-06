const _mod_test = require('node:test');
const test = _mod_test.default || _mod_test;
const { after, before, describe } = _mod_test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {
  QUARANTINE_REASONS,
  validateIngestRecord,
  quarantineRecord,
  readQuarantineRecords,
  computePayloadHash,
  getQuarantineMetrics,
  pruneQuarantineRecords,
} = require('../../../../../backend/data/ingestion/validation/quarantine.ts');
const { FAMILIES_MANIFEST, runIngestBatch } = require('../../../../../backend/data/ingestion/ingestion.ts');
const { writeTsIndex, readTsIndex } = require('../../../../../backend/data/storage/ts_index_storage.ts');

describe('Ingestion Staging & Quarantine Engine', () => {
  let tempQuarantineDir: string;

  before(() => {
    tempQuarantineDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sovereign_quarantine_test_'));
  });

  after(() => {
    try {
      if (tempQuarantineDir && fs.existsSync(tempQuarantineDir)) {
        fs.rmSync(tempQuarantineDir, { recursive: true, force: true });
      }
    } catch {}
  });

  test('validateIngestRecord passes valid market observation', () => {
    const valid = {
      timestamp: new Date().toISOString(),
      open: 100.5,
      high: 105.0,
      low: 99.0,
      close: 102.3,
      value: 1000000,
    };
    const result = validateIngestRecord(valid, 'equities');
    assert.equal(result.valid, true);
  });

  test('validateIngestRecord detects NON_FINITE_PRICE', () => {
    const nanPrice = { close: Number.NaN, open: 100 };
    assert.equal(validateIngestRecord(nanPrice).reason, QUARANTINE_REASONS.NON_FINITE_PRICE);
    const negativePrice = { close: -5.0, open: 100 };
    assert.equal(validateIngestRecord(negativePrice).reason, QUARANTINE_REASONS.NON_FINITE_PRICE);
    const infPrice = { close: Number.POSITIVE_INFINITY, open: 100 };
    assert.equal(validateIngestRecord(infPrice).reason, QUARANTINE_REASONS.NON_FINITE_PRICE);
  });

  test('validateIngestRecord accepts finite signed macro values only', () => {
    assert.equal(validateIngestRecord({ value: -0.25 }, 'macro').valid, true);
    assert.equal(validateIngestRecord({ value: 0 }, 'macro').valid, true);
    assert.equal(validateIngestRecord({ value: Number.NaN }, 'macro').reason, QUARANTINE_REASONS.NON_FINITE_PRICE);
    assert.equal(validateIngestRecord({ close: -0.25 }, 'macro').reason, QUARANTINE_REASONS.NON_FINITE_PRICE);
    assert.equal(validateIngestRecord({ value: -0.25 }, 'equities').reason, QUARANTINE_REASONS.NON_FINITE_PRICE);
  });

  test('validateIngestRecord detects NEGATIVE_SPREAD', () => {
    const inverted = { bid: 105.0, ask: 95.0, timestamp: Date.now() };
    const result = validateIngestRecord(inverted);
    assert.equal(result.valid, false);
    assert.equal(result.reason, QUARANTINE_REASONS.NEGATIVE_SPREAD);
  });

  test('validateIngestRecord detects TIME_JUMP on future timestamps and malformed dates', () => {
    const malformed = { close: 100, timestamp: 'invalid-date-string' };
    assert.equal(validateIngestRecord(malformed).reason, QUARANTINE_REASONS.TIME_JUMP);
    const futureTime = Date.now() + 10 * 60 * 1000; // 10 minutes in future (> 5m threshold)
    const futureRecord = { close: 100, timestamp: futureTime };
    assert.equal(validateIngestRecord(futureRecord).reason, QUARANTINE_REASONS.TIME_JUMP);
  });

  test('validateIngestRecord detects MALFORMED_ROW on non-object input', () => {
    assert.equal(validateIngestRecord(null).reason, QUARANTINE_REASONS.MALFORMED_ROW);
    assert.equal(validateIngestRecord('string-row').reason, QUARANTINE_REASONS.MALFORMED_ROW);
    assert.equal(validateIngestRecord([1, 2, 3]).reason, QUARANTINE_REASONS.MALFORMED_ROW);
  });

  test('quarantineRecord persists forensic JSONL with hash and reason code', () => {
    const badRecord = { symbol: 'BADCOIN', close: -99.9, timestamp: Date.now() };
    const event = quarantineRecord(badRecord, QUARANTINE_REASONS.NON_FINITE_PRICE, 'Negative close price detected', {
      family: 'crypto',
      symbol: 'BADCOIN',
      storageDir: tempQuarantineDir,
      now: '2026-10-08T10:00:00Z',
    });
    assert.equal(event.family, 'crypto');
    assert.equal(event.symbol, 'BADCOIN');
    assert.equal(event.reason_code, QUARANTINE_REASONS.NON_FINITE_PRICE);
    assert.equal(event.payload_hash, computePayloadHash(badRecord));
    const records = readQuarantineRecords({ family: 'crypto', storageDir: tempQuarantineDir });
    assert.equal(records.length, 1);
    assert.equal(records[0]?.symbol, 'BADCOIN');
    assert.equal(records[0]?.reason_code, QUARANTINE_REASONS.NON_FINITE_PRICE);
  });

  test('runIngestBatch isolates bad records without failing batch', async () => {
    const mockConfig = {
      crypto: { enabled: true, symbols: ['TEST_PAIR'], providers: ['binance'], timeframes: ['1d'] },
    };
    const cryptoManifest = FAMILIES_MANIFEST.find((family: Record<string, any>) => family.id === 'crypto');
    assert.ok(cryptoManifest);
    const originalFetcher = cryptoManifest.fetcher;
    try {
      cryptoManifest.fetcher = async () => [
        { open: 100, high: 105, low: 98, close: 102, timestamp: Date.now() - 1000 },
        { open: 100, high: 105, low: 98, close: -1, timestamp: Date.now() - 1000 },
        { open: 100, high: 105, low: 98, close: 102, timestamp: 'bad-date' },
      ];
      const snapshot = await runIngestBatch(mockConfig, { family: 'crypto', quarantineDir: tempQuarantineDir });
      assert.equal(snapshot.sources.length, 1);
      assert.equal(snapshot.quarantine_count, 2);
      assert.equal(snapshot.sources[0]?.close, 102);
      const quarantined = readQuarantineRecords({ family: 'crypto', storageDir: tempQuarantineDir });
      assert.equal(quarantined.length, 3);
    } finally {
      cryptoManifest.fetcher = originalFetcher;
    }
  });

  test('real Binance provider response flows through ingestion validation into quarantine JSONL', async () => {
    const originalFetch = globalThis.fetch;
    const seamQuarantineDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-ingestion-quarantine-seam_'));
    globalThis.fetch = async () => new Response(JSON.stringify([
      [Date.now() - 1000, '100', '105', '98', '102', '10'],
      [Date.now() - 500, '100', '105', '98', '-1', '10'],
    ]), { status: 200, headers: { 'content-type': 'application/json' } });
    try {
      const snapshot = await runIngestBatch(
        { crypto: { enabled: true, symbols: ['TEST_PAIR'], providers: ['binance'], timeframes: ['1d'] } },
        { family: 'crypto', quarantineDir: seamQuarantineDir },
      );
      assert.equal(snapshot.sources.length, 1);
      assert.equal(snapshot.quarantine_count, 1);
      assert.equal(snapshot.errors.length, 0);
      const quarantined = readQuarantineRecords({ family: 'crypto', storageDir: seamQuarantineDir });
      assert.equal(quarantined.length, 1);
      assert.equal(quarantined[0]?.reason_code, QUARANTINE_REASONS.NON_FINITE_PRICE);
      assert.equal((quarantined[0]?.raw_payload as Record<string, unknown>).close, -1);
    } finally {
      globalThis.fetch = originalFetch;
      fs.rmSync(seamQuarantineDir, { recursive: true, force: true });
    }
  });

  test('getQuarantineMetrics: calculates totals, reasons, and latest anomaly correctly', () => {
    const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sov_qmetrics_'));
    try {
      quarantineRecord({ symbol: 'BAD1', close: -5 }, QUARANTINE_REASONS.NON_FINITE_PRICE, 'Negative price', {
        storageDir: testDir, family: 'crypto', now: new Date('2026-10-01T10:00:00Z'),
      });
      quarantineRecord({ symbol: 'BAD2', bid: 10, ask: 9 }, QUARANTINE_REASONS.NEGATIVE_SPREAD, 'Inverted spread', {
        storageDir: testDir, family: 'trad', now: new Date('2026-10-02T12:00:00Z'),
      });
      const metrics = getQuarantineMetrics({ storageDir: testDir });
      assert.equal(metrics.total_quarantined, 2);
      assert.equal(metrics.file_count, 2);
      assert.equal(metrics.by_reason[QUARANTINE_REASONS.NON_FINITE_PRICE], 1);
      assert.equal(metrics.by_reason[QUARANTINE_REASONS.NEGATIVE_SPREAD], 1);
      assert.equal(metrics.by_family['crypto'], 1);
      assert.equal(metrics.by_family['trad'], 1);
      assert.ok(metrics.latest_anomaly);
      assert.equal(metrics.latest_anomaly.symbol, 'BAD2');
    } finally {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  test('pruneQuarantineRecords: removes files older than retention days while preserving fresh ones', () => {
    const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sov_qprune_'));
    try {
      quarantineRecord({ symbol: 'OLD1' }, QUARANTINE_REASONS.MALFORMED_ROW, 'Old failure', {
        storageDir: testDir, family: 'general', now: new Date('2026-08-01T00:00:00Z'),
      });
      quarantineRecord({ symbol: 'FRESH1' }, QUARANTINE_REASONS.MALFORMED_ROW, 'Recent failure', {
        storageDir: testDir, family: 'general', now: new Date('2026-10-15T00:00:00Z'),
      });
      const evalTime = new Date('2026-10-16T00:00:00Z');
      const pruneRes = pruneQuarantineRecords(30, { storageDir: testDir, now: evalTime });
      assert.equal(pruneRes.pruned_files, 1);
      assert.ok(pruneRes.freed_bytes > 0);
      const remaining = readQuarantineRecords({ storageDir: testDir });
      assert.equal(remaining.length, 1);
      assert.equal(remaining[0]?.symbol, 'FRESH1');
    } finally {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  test('Issue #90: enforces OHLC bar envelope and volume invariants while preserving descending backfills', () => {
    const tsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sov_ohlc_envelope_'));
    try {
      const invertedHighLow = validateIngestRecord({
        symbol: 'BTCUSDT', open: 100, high: 95, low: 105, close: 100, volume: 10,
      }, 'crypto');
      assert.equal(invertedHighLow.valid, false);
      assert.equal(invertedHighLow.reason, QUARANTINE_REASONS.NEGATIVE_SPREAD);
      const closeOutsideEnvelope = validateIngestRecord({
        symbol: 'BTCUSDT', open: 100, high: 105, low: 98, close: 110, volume: 10,
      }, 'crypto');
      assert.equal(closeOutsideEnvelope.valid, false);
      assert.equal(closeOutsideEnvelope.reason, QUARANTINE_REASONS.NEGATIVE_SPREAD);
      const negativeVolume = validateIngestRecord({
        symbol: 'BTCUSDT', open: 100, high: 105, low: 98, close: 102, volume: -5,
      }, 'crypto');
      assert.equal(negativeVolume.valid, false);
      assert.equal(negativeVolume.reason, QUARANTINE_REASONS.MALFORMED_ROW);
      writeTsIndex(tsDir, { sources: [
        { symbol: 'BTCUSDT', family: 'crypto', provider: 'binance', timeframe: '1h', timestamp: '2026-10-01T03:00:00.000Z', open: 102, high: 106, low: 101, close: 105, volume: 12 },
        { symbol: 'BTCUSDT', family: 'crypto', provider: 'binance', timeframe: '1h', timestamp: '2026-10-01T02:00:00.000Z', open: 101, high: 104, low: 100, close: 102, volume: 11 },
        { symbol: 'BTCUSDT', family: 'crypto', provider: 'binance', timeframe: '1h', timestamp: '2026-10-01T01:00:00.000Z', open: 100, high: 103, low: 99, close: 101, volume: 10 },
        { symbol: 'BTCUSDT', family: 'crypto', provider: 'binance', timeframe: '1h', timestamp: '2026-10-01T04:00:00.000Z', open: 105, high: 90, low: 110, close: 100, volume: 10 },
        { symbol: 'BTCUSDT', family: 'crypto', provider: 'binance', timeframe: '1h', timestamp: '2026-10-01T05:00:00.000Z', open: 105, high: 110, low: 100, close: 108, volume: -1 },
      ] });
      const stored = readTsIndex(tsDir, 'BTCUSDT', '1h');
      assert.equal(stored?.length, 3, 'Must preserve 3 valid descending bars and exclude 2 malformed bars');
      assert.deepEqual(stored?.map((bar: Record<string, any>) => bar.timestamp), [
        '2026-10-01T01:00:00.000Z', '2026-10-01T02:00:00.000Z', '2026-10-01T03:00:00.000Z',
      ]);
    } finally {
      fs.rmSync(tsDir, { recursive: true, force: true });
    }
  });
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  computePayloadHash,
  getQuarantineMetrics,
  pruneQuarantineRecords,
  quarantineRecord,
  QUARANTINE_REASONS,
  readQuarantineRecords,
  validateIngestRecord,
} = require('../../../../../backend/data/ingestion/validation/quarantine.ts');

function withTempDir(run: (directory: string) => void): void {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-quarantine-'));
  try {
    run(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('validates finite signed macro values, market prices, OHLC, volume, spread, and timestamps', () => {
  assert.equal(validateIngestRecord({ value: -0.25 }, 'macro').valid, true);
  assert.equal(validateIngestRecord({ value: 0 }, 'macro').valid, true);
  assert.equal(validateIngestRecord({ value: -0.25 }, 'equities').reason, QUARANTINE_REASONS.NON_FINITE_PRICE);
  assert.equal(validateIngestRecord({ value: Number.NaN }, 'macro').reason, QUARANTINE_REASONS.NON_FINITE_PRICE);
  assert.equal(validateIngestRecord({ close: -1 }).reason, QUARANTINE_REASONS.NON_FINITE_PRICE);
  assert.equal(validateIngestRecord({ high: 4, low: 5 }).reason, QUARANTINE_REASONS.NEGATIVE_SPREAD);
  assert.equal(validateIngestRecord({ volume: -1 }).reason, QUARANTINE_REASONS.MALFORMED_ROW);
  assert.equal(validateIngestRecord({ bid: 5, ask: 4 }).reason, QUARANTINE_REASONS.NEGATIVE_SPREAD);
  assert.equal(validateIngestRecord({ timestamp: 'not-a-date' }).reason, QUARANTINE_REASONS.TIME_JUMP);
  assert.equal(validateIngestRecord({ timestamp: Date.now() + 10 * 60_000 }).reason, QUARANTINE_REASONS.TIME_JUMP);
  assert.equal(validateIngestRecord(null).reason, QUARANTINE_REASONS.MALFORMED_ROW);
  assert.equal(validateIngestRecord([1]).reason, QUARANTINE_REASONS.MALFORMED_ROW);
});

test('persists forensic JSONL, reads/filter records, and aggregates metrics including malformed lines', () => {
  withTempDir((storageDir) => {
    const payload = { symbol: 'FIXTURE', close: -1 };
    const event = quarantineRecord(payload, QUARANTINE_REASONS.NON_FINITE_PRICE, 'negative', {
      storageDir,
      family: 'equities',
      now: '2026-10-08T10:00:00Z',
    });
    assert.equal(event.payload_hash, computePayloadHash(payload));
    assert.equal(event.quarantined_at, '2026-10-08T10:00:00.000Z');
    const file = path.join(storageDir, 'equities_2026-10-08.jsonl');
    fs.appendFileSync(file, '{broken json}\n', 'utf8');
    assert.equal(readQuarantineRecords({ storageDir, family: 'equities' }).length, 1);
    assert.equal(readQuarantineRecords({ storageDir, family: 'macro' }).length, 0);
    const metrics = getQuarantineMetrics({ storageDir });
    assert.equal(metrics.total_quarantined, 1);
    assert.equal(metrics.file_count, 1);
    assert.equal(metrics.by_reason[QUARANTINE_REASONS.NON_FINITE_PRICE], 1);
    assert.equal(metrics.by_family.equities, 1);
    assert.equal(metrics.latest_anomaly?.symbol, 'FIXTURE');
  });
});

test('prunes dated files older than retention and preserves recent and non-matching files', () => {
  withTempDir((storageDir) => {
    quarantineRecord({ symbol: 'OLD' }, 'MALFORMED_ROW', 'old', {
      storageDir,
      family: 'general',
      now: '2026-08-01T00:00:00Z',
    });
    quarantineRecord({ symbol: 'FRESH' }, 'MALFORMED_ROW', 'fresh', {
      storageDir,
      family: 'general',
      now: '2026-10-15T00:00:00Z',
    });
    fs.writeFileSync(path.join(storageDir, 'unmatched.jsonl'), 'keep');
    const result = pruneQuarantineRecords(30, { storageDir, now: '2026-10-16T00:00:00Z' });
    assert.equal(result.pruned_files, 1);
    assert.ok(result.freed_bytes > 0);
    assert.deepEqual(fs.readdirSync(storageDir).sort(), ['general_2026-10-15.jsonl', 'unmatched.jsonl']);
  });
});

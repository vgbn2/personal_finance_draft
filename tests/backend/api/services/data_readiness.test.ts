const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  checkDataSeriesSufficiency,
  checkSnapshotReadiness,
} = require('../../../../backend/api/services/data_readiness.ts');

test('data_readiness - snapshot readiness check', () => {
  const missingResult = checkSnapshotReadiness(path.join(os.tmpdir(), 'opencode-missing-snapshot.json'));
  assert.equal(missingResult.ok, false);
  assert.equal(missingResult.error_code, 'snapshot_not_found');
  assert.equal(missingResult.status, 503);
});

test('data_readiness - series sufficiency check', () => {
  const insufficient = checkDataSeriesSufficiency([1, 2, 3], 10);
  assert.equal(insufficient.ok, false);
  assert.equal(insufficient.error_code, 'insufficient_bars');
  assert.equal(insufficient.status, 422);

  const sufficient = checkDataSeriesSufficiency([1, 2, 3, 4, 5], 5);
  assert.equal(sufficient.ok, true);
  assert.equal(sufficient.bars_count, 5);
});

test('snapshot readiness reads JSON and checks actual mtime', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-readiness-'));
  const snapshot = path.join(directory, 'snapshot.json');
  try {
    fs.writeFileSync(snapshot, '{"ready":true}', 'utf8');
    const result = checkSnapshotReadiness(snapshot);
    assert.equal(result.ok, true);
    assert.deepEqual(result.data, { ready: true });
    assert.equal(result.mtime_ms, fs.statSync(snapshot).mtimeMs);

    fs.writeFileSync(snapshot, '{malformed', 'utf8');
    const corrupt = checkSnapshotReadiness(snapshot);
    assert.equal(corrupt.ok, false);
    assert.equal(corrupt.error_code, 'snapshot_corrupt');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

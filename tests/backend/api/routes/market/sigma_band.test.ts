const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const sigmaBandMod = require('../../../../../backend/api/routes/market/sigma_band.ts');
const sigmaBandRoute = sigmaBandMod.default || sigmaBandMod;

test('sigma_band route - status status code mapping', () => {
  assert.equal(sigmaBandRoute.status({ ok: true }), 200);
  assert.equal(sigmaBandRoute.status({ ok: false, error: 'snapshot_not_found' }), 503);
  assert.equal(sigmaBandRoute.status({ ok: false, error: 'insufficient_bars' }), 422);
  assert.equal(sigmaBandRoute.status(null), 503);
});

test('sigma-band calculation reads a real snapshot and reports actual bands', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-sigma-'));
  const snapshot = path.join(directory, 'snapshot.json');
  try {
    fs.writeFileSync(snapshot, JSON.stringify({ records: Array.from({ length: 5 }, (_, i) => ({
      symbol: 'AAPL', timeframe: '1d', timestamp: `2026-01-0${i + 1}`, close: i + 1,
    })) }), 'utf8');
    const result = sigmaBandRoute.computeSigmaBand({ period: 5 }, { snapshotPath: snapshot });
    assert.equal(result.ok, true);
    assert.equal(result.bars_used, 5);
    assert.equal((result.current as { middle: number }).middle, 3);
    assert.equal(sigmaBandRoute.status(result as { ok?: boolean; error?: string }), 200);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('sigma-band reports missing snapshots and insufficient bars from disk data', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-sigma-'));
  const snapshot = path.join(directory, 'snapshot.json');
  try {
    assert.equal(sigmaBandRoute.computeSigmaBand({}, { snapshotPath: path.join(directory, 'missing.json') }).error, 'snapshot_not_found');
    fs.writeFileSync(snapshot, JSON.stringify({ records: [{ symbol: 'AAPL', timeframe: '1d', close: 1 }] }), 'utf8');
    const insufficient = sigmaBandRoute.computeSigmaBand({ period: 5 }, { snapshotPath: snapshot });
    assert.equal(insufficient.error, 'insufficient_bars');
    assert.equal(insufficient.bars_available, 1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('sigma-band counts and charts only bars with finite closes', (t: any) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-sigma-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const snapshot = path.join(directory, 'snapshot.json');
  const records = [1, 'invalid', 2, 3, 4].map((close, i) => ({
    symbol: 'AAPL', timeframe: '1d', timestamp: `2026-01-0${i + 1}`, close,
  }));
  fs.writeFileSync(snapshot, JSON.stringify({ records }));
  const insufficient = sigmaBandRoute.computeSigmaBand({ period: 5 }, { snapshotPath: snapshot });
  assert.equal(insufficient.error, 'insufficient_bars');
  assert.equal(insufficient.bars_available, 4);
  assert.equal(sigmaBandRoute.status(insufficient), 422);

  records.push({ symbol: 'AAPL', timeframe: '1d', timestamp: '2026-01-06', close: 5 });
  fs.writeFileSync(snapshot, JSON.stringify({ records }));
  const result = sigmaBandRoute.computeSigmaBand({ period: 5 }, { snapshotPath: snapshot });
  assert.equal(result.ok, true);
  assert.equal(result.bars_used, 5);
  assert.equal((result.current as { middle: number }).middle, 3);
  const series = result.series as Array<{ t: string; close: number }>;
  assert.deepEqual(series.map(({ t, close }) => [t, close]), [
    ['2026-01-03', 2],
    ['2026-01-04', 3],
    ['2026-01-05', 4],
    ['2026-01-06', 5],
  ]);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fetchPaginated } = require('../../../../backend/data/ingestion/backfill.ts');
const { writeTsIndex } = require('../../../../backend/data/storage/ts_index_storage.ts');

const DAY_MS = 24 * 60 * 60 * 1000;

function makeTmpTsDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-paginated-gap-aware-'));
}

function seedDailyBars(tsDir: string, symbol: string, fromMs: number, toMs: number): void {
  const sources = [];
  for (let timestamp = fromMs; timestamp <= toMs; timestamp += DAY_MS) {
    sources.push({ timestamp: new Date(timestamp).toISOString(), open: 1, high: 1, low: 1, close: 1, volume: 1, symbol, family: 'crypto', timeframe: '1d', provider: 'test' });
  }
  writeTsIndex(tsDir, { sources });
}

function makeRecordingFetchFn() {
  const calls: Array<{ startTs: number; endTs: number }> = [];
  const fetchFn = async (...args: Array<string | number>) => {
    calls.push({ startTs: args[3] as number, endTs: args[4] as number });
    return [];
  };
  return { fetchFn, calls };
}

test('fetchPaginated without options.tsDir is unaffected (existing behavior for all other callers)', async () => {
  const { fetchFn, calls } = makeRecordingFetchFn();
  const now = Date.now();
  await fetchPaginated('BTCUSDT', '1d', 30, 'crypto', fetchFn, now); // no options at all
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.startTs, now - 30 * DAY_MS, 'walks the full requested window when tsDir is not supplied');
});

test('fetchPaginated narrows the fetch window when the ts-index already covers the tail of the request', async () => {
  const tsDir = makeTmpTsDir();
  try {
    const now = Date.now();
    seedDailyBars(tsDir, 'BTCUSDT', now - 10 * DAY_MS, now - 2 * DAY_MS);

    const { fetchFn, calls } = makeRecordingFetchFn();
    const result = await fetchPaginated('BTCUSDT', '1d', 30, 'crypto', fetchFn, now, { tsDir });

    assert.equal(calls.length, 1);
    // Narrowed to 1 day before the last covered bar (now-2d), not the full 30-day ask.
    assert.equal(calls[0]!.startTs, now - 3 * DAY_MS);
    assert.equal(calls[0]!.endTs, now);

    assert.ok(result.backfillMeta?.gap_aware, 'metadata flags that gap-aware narrowing happened');
    assert.equal(result.backfillMeta?.gap_aware?.narrowed_to_start_ts, now - 3 * DAY_MS);
    assert.equal(result.backfillMeta?.requested_start_ts, now - 30 * DAY_MS,
      'the metadata still reports the original full ask, separately from what was actually narrowed/fetched');
  } finally {
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('fetchPaginated does not narrow when existing coverage does not reach the requested window at all', async () => {
  const tsDir = makeTmpTsDir();
  try {
    const now = Date.now();
    // Existing data is old and stale -- far older than the requested 30-day window.
    seedDailyBars(tsDir, 'BTCUSDT', now - 200 * DAY_MS, now - 100 * DAY_MS);

    const { fetchFn, calls } = makeRecordingFetchFn();
    const result = await fetchPaginated('BTCUSDT', '1d', 30, 'crypto', fetchFn, now, { tsDir });

    assert.equal(calls[0]!.startTs, now - 30 * DAY_MS, 'falls back to the full window -- stale coverage has nothing useful to skip');
    assert.equal(result.backfillMeta?.gap_aware, null);
  } finally {
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('fetchPaginated falls back to the full window when no coverage exists yet for the symbol', async () => {
  const tsDir = makeTmpTsDir(); // empty -- never backfilled
  try {
    const now = Date.now();
    const { fetchFn, calls } = makeRecordingFetchFn();
    const result = await fetchPaginated('NEVERFETCHED', '1d', 30, 'crypto', fetchFn, now, { tsDir });

    assert.equal(calls[0]!.startTs, now - 30 * DAY_MS);
    assert.equal(result.backfillMeta?.gap_aware, null);
  } finally {
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('fetchPaginated treats a coverage-probe error as best-effort and still completes the full fetch', async (t: any) => {
  const now = Date.now();
  const { fetchFn, calls } = makeRecordingFetchFn();
  // A tsDir that doesn't exist on disk -- readCoverage handles this internally
  // (returns "not exists"), so this also doubles as a not-a-real-directory check.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-paginated-gap-aware-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bogusTsDir = path.join(root, 'not-a-real-directory');
  const result = await fetchPaginated('BTCUSDT', '1d', 30, 'crypto', fetchFn, now, { tsDir: bogusTsDir });
  assert.equal(calls[0]!.startTs, now - 30 * DAY_MS);
  assert.equal(result.backfillMeta?.gap_aware, null);
});

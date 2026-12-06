const test = require('node:test');
const assert = require('node:assert/strict');

const fsPromises = require('node:fs/promises');
const { setFetchJsonForTest } = require('../../../../backend/data/providers/common.ts');
const marketValidationPath = require.resolve('../../../../backend/research/contracts/analysis/validation.ts');
const macroStorePath = require.resolve('../../../../backend/data/storage/macro_store.ts');
const fileLockPath = require.resolve('../../../../backend/services/runtime/file_lock.ts');
const ingestPath = require.resolve('../../../../backend/scripts/data_ops/ingest_market_data/index.ts');

async function withStubbedIngestEnvironment(t, fetchJsonImpl, run) {
  const originalValidation = require.cache[marketValidationPath];
  const originalMacroStore = require.cache[macroStorePath];
  const originalFileLock = require.cache[fileLockPath];
  const originalWriteFile = fsPromises.writeFile;
  const originalMkdir = fsPromises.mkdir;
  const originalReadFile = fsPromises.readFile;
  const prevFredApiKey = process.env.FRED_API_KEY;

  t.after(() => {
    setFetchJsonForTest(null);
    if (prevFredApiKey === undefined) delete process.env.FRED_API_KEY;
    else process.env.FRED_API_KEY = prevFredApiKey;
  });

  process.env.FRED_API_KEY = 'test-fred-key';
  setFetchJsonForTest(fetchJsonImpl);

  require.cache[marketValidationPath] = {
    id: marketValidationPath,
    filename: marketValidationPath,
    loaded: true,
    exports: {
      readSnapshot: () => ({ sources: [] }),
      readTsIndex: () => ({ sources: [] }),
      recordKey: (_record, index) => `record-${index}`,
      validateSnapshot: (snapshot) => ({
        report: {
          rejected_keys: [],
          freshness: { stale_records: 0 },
          source_count: snapshot.sources.length,
        },
      }),
      mergeSnapshots: (_existing, snapshot) => snapshot,
      writePartitionedSnapshot: () => {},
      writeTsIndex: () => {},
    },
  };

  require.cache[macroStorePath] = {
    id: macroStorePath,
    filename: macroStorePath,
    loaded: true,
    exports: {
      saveMacroObservations: async () => ({
        configured: false,
        skipped: true,
        written: 0,
        records: 0,
        units: {},
      }),
    },
  };

  require.cache[fileLockPath] = {
    id: fileLockPath,
    filename: fileLockPath,
    loaded: true,
    exports: {
      withFileLockSync: () => {},
    },
  };

  fsPromises.mkdir = async () => {};
  fsPromises.writeFile = async () => {};
  fsPromises.readFile = originalReadFile;

  try {
    return await run(require(ingestPath));
  } finally {
    fsPromises.writeFile = originalWriteFile;
    fsPromises.mkdir = originalMkdir;
    fsPromises.readFile = originalReadFile;

    if (originalValidation) require.cache[marketValidationPath] = originalValidation;
    else delete require.cache[marketValidationPath];

    if (originalMacroStore) require.cache[macroStorePath] = originalMacroStore;
    else delete require.cache[macroStorePath];

    if (originalFileLock) require.cache[fileLockPath] = originalFileLock;
    else delete require.cache[fileLockPath];
  }
}

test('macro history ingest path returns canonical history rows through the full ingest entrypoint', async (t) => {
  await withStubbedIngestEnvironment(t, async (url) => {
    assert.match(String(url), /api\.stlouisfed\.org\/fred\/series\/observations/);
    return {
      observations: [
        { date: '2026-05-01', value: '2.5', realtime_start: '2026-05-01' },
        { date: '2026-05-08', value: '2.75', realtime_start: '2026-05-08' },
      ],
    };
  }, async ({ ingestMarketData }) => {
    const snapshot = await ingestMarketData({ family: 'macro', historyDays: 30 });
    const macroRows = snapshot.sources.filter((row) => row.family === 'macro');

    assert.ok(macroRows.length > 0);
    assert.ok(macroRows.every((row) => row.source === 'fred'));
    assert.ok(macroRows.every((row) => row.series));
    assert.ok(macroRows.every((row) => typeof row.value === 'number'));
    assert.equal(snapshot.errors.length, 0);
    assert.equal(snapshot.deduplication.policy, 'provider_priority_then_quality');

    console.log(JSON.stringify({
      type: 'macro_ingest_contract',
      records: macroRows.length,
      sample_series: macroRows[0].series,
      sample_timestamp: macroRows[0].timestamp,
      quality_filter_policy: snapshot.quality_filter.policy,
    }, null, 2));
  });
});

test('reserves history ingest path keeps country and metric context through the full ingest entrypoint', async (t) => {
  await withStubbedIngestEnvironment(t, async (url) => {
    assert.match(String(url), /api\.worldbank\.org\/v2\/country\//);
    return [
      { page: 1 },
      [
        { date: '2025', value: 1.5 },
      ],
    ];
  }, async ({ ingestMarketData }) => {
    const snapshot = await ingestMarketData({ family: 'reserves', historyDays: 3650 });
    const reserveRows = snapshot.sources.filter((row) => row.family === 'reserves');

    assert.ok(reserveRows.length > 0);
    assert.ok(reserveRows.every((row) => row.source === 'worldbank'));
    assert.ok(reserveRows.every((row) => row.country));
    assert.ok(reserveRows.every((row) => row.metric));
    assert.equal(snapshot.errors.length, 0);

    console.log(JSON.stringify({
      type: 'reserves_ingest_contract',
      records: reserveRows.length,
      sample_country: reserveRows[0].country,
      sample_metric: reserveRows[0].metric,
      sample_timestamp: reserveRows[0].timestamp,
    }, null, 2));
  });
});

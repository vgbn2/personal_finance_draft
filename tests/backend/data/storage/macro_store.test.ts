const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

declare global {
  var __macroStoreClientFactory: ((url: string, key: string, options: {
    auth: { persistSession: false; autoRefreshToken: false; detectSessionInUrl: false };
  }) => unknown) | undefined;
}

async function withIsolatedStore(
  t: test.TestContext,
  { configured = false }: { configured?: boolean } = {},
  run: (store: Record<string, any>) => void | Promise<void>,
): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'macro-store-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const modulePath = path.join(root, 'backend/data/storage/macro_store.ts');
  const files = [
    'backend/data/storage/macro_store.ts',
    'backend/services/runtime/env.ts',
    'backend/services/runtime/env_pipeline.ts',
    'backend/services/runtime/environment_manifest.ts',
    'backend/services/runtime/paths.ts',
    'backend/services/runtime/config_loader.ts',
    'backend/data/providers/common.ts',
  ];
  for (const file of files) {
    const destination = path.join(root, file);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.copyFile(new URL(`../../../../${file}`, pathToFileURL(__filename).href), destination);
  }

  const previous: Record<string, string | undefined> = {};
  try {
    for (const key of [
      'SOVEREIGN_SKIP_DOTENV', 'SOVEREIGN_SUPABASE_URL', 'SOVEREIGN_SUPABASE_SECRET_KEY',
      'SOVEREIGN_SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
    ]) {
      previous[key] = process.env[key];
      delete process.env[key];
    }
    process.env.SOVEREIGN_SKIP_DOTENV = '1';
    if (configured) {
      process.env.SOVEREIGN_SUPABASE_URL = 'https://example.supabase.co';
      process.env.SOVEREIGN_SUPABASE_SECRET_KEY = 'fixture-secret';
      const packagePath = path.join(root, 'node_modules/@supabase/supabase-js');
      await fs.mkdir(packagePath, { recursive: true });
      await fs.writeFile(path.join(packagePath, 'package.json'), '{"main":"index.cjs"}');
      await fs.writeFile(path.join(packagePath, 'index.cjs'), `
      exports.createClient = (...args) => globalThis.__macroStoreClientFactory(...args);
    `);
    }

    const store = await import(`${pathToFileURL(modulePath).href}?test=${Date.now()}-${Math.random()}`);
    await run(store);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    globalThis.__macroStoreClientFactory = undefined;
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('normalizes macro units and builds canonical rows', async (t) => {
  await withIsolatedStore(t, {}, ({ normalizeMacroObservation, signedLog1p, buildMacroObservationRows }) => {
    const cpi = { family: 'macro', series: 'CPI', source: 'fred', timestamp: '2026-04-01T00:00:00.000Z', value: 332.407 };
    const adp = { family: 'macro', series: 'ADP', source: 'fred', timestamp: '2026-03-14T00:00:00.000Z', value: 132295000 };
    const normalizedCpi = normalizeMacroObservation(cpi);
    const normalizedAdp = normalizeMacroObservation(adp);
    assert.equal(normalizedCpi.unit, 'index_points');
    assert.equal(normalizedAdp.unit, 'count');
    assert.equal(normalizedCpi.normalization_method, 'signed_log1p');
    assert.equal(normalizedCpi.normalized_value, signedLog1p(332.407));
    assert.equal(normalizedAdp.normalized_value, signedLog1p(132295000));
    assert.equal(normalizedCpi.point_in_time_eligible, false);

    const rows = buildMacroObservationRows([cpi, adp, {
      family: 'reserves', source: 'worldbank', country_code: 'USA', timestamp: '2025-01-01T00:00:00.000Z', value: 1.5,
    }]);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.series, 'CPI');
    assert.equal(rows[1]!.series, 'ADP');
    assert.equal(rows[0]!.observed_at, '2026-04-01T00:00:00.000Z');
  });
});

test('exports the complete macro store API and preserves revision identity', async (t) => {
  await withIsolatedStore(t, {}, (store) => {
    assert.deepEqual(Object.keys(store).sort(), [
      'MACRO_SERIES_UNITS', 'buildMacroObservationRows', 'isConfigured', 'macroRevisionId',
      'normalizeMacroObservation', 'saveMacroObservations', 'selectMacroObservationsAsOf', 'signedLog1p',
    ]);
    assert.equal(store.macroRevisionId({
      source: 'fred', series: 'GDP', periodEnd: '2026-03-31', availableAt: '2026-04-29', vintage: null,
    }), 'fred:GDP:2026-03-31:2026-04-29:initial');
  });
});

test('skips storage when cloud database is unconfigured', async (t) => {
  await withIsolatedStore(t, {}, async ({ saveMacroObservations, isConfigured }) => {
    assert.equal(isConfigured(), false);
    const result = await saveMacroObservations([{
      family: 'macro', series: 'CPI', timestamp: '2026-04-01T00:00:00.000Z', value: 332.407,
    }]);
    assert.deepEqual(result, {
      configured: false, skipped: true, written: 0, records: 1, units: { index_points: 1 },
    });
  });
});

test('selects only point-in-time revisions visible at the decision time', async (t) => {
  await withIsolatedStore(t, {}, ({ buildMacroObservationRows, selectMacroObservationsAsOf }) => {
    const revisions = [
      { family: 'macro', series: 'GDP', source: 'fred', period_end: '2026-03-31T00:00:00.000Z', released_at: '2026-04-29T12:30:00.000Z', available_at: '2026-04-29T12:30:00.000Z', ingested_at: '2026-04-29T12:31:00.000Z', vintage: 'advance', value: 100 },
      { family: 'macro', series: 'GDP', source: 'fred', period_end: '2026-03-31T00:00:00.000Z', released_at: '2026-05-28T12:30:00.000Z', available_at: '2026-05-28T12:30:00.000Z', ingested_at: '2026-05-28T12:31:00.000Z', vintage: 'second', value: 102 },
      { family: 'macro', series: 'GDP', source: 'fred', period_end: '2026-03-31T00:00:00.000Z', released_at: '2026-04-30T12:30:00.000Z', available_at: '2026-04-30T12:30:00.000Z', ingested_at: '2026-05-10T12:31:00.000Z', vintage: 'delayed_ingest', value: 101 },
      { family: 'macro', series: 'GDP', source: 'fred', period_end: '2026-03-31T00:00:00.000Z', timestamp: '2026-03-31T00:00:00.000Z', value: 103 },
    ];
    const normalized = buildMacroObservationRows(revisions);
    const early = selectMacroObservationsAsOf(revisions, '2026-05-01T00:00:00.000Z');
    const late = selectMacroObservationsAsOf(revisions, '2026-06-01T00:00:00.000Z');
    assert.equal(normalized.length, 4);
    assert.equal(normalized.filter((row: Record<string, any>) => row.point_in_time_eligible).length, 3);
    assert.ok(early[0]);
    assert.ok(late[0]);
    assert.equal(early.length, 1);
    assert.equal(early[0].value, 100);
    assert.equal(early[0].vintage, 'advance');
    assert.equal(late.length, 1);
    assert.equal(late[0].value, 102);
    assert.equal(late[0].vintage, 'second');
    assert.notEqual(normalized[0]!.revision_id, normalized[1]!.revision_id);
  });
});

test('writes batches through the Supabase upsert contract', async (t) => {
  await withIsolatedStore(t, { configured: true }, async ({ isConfigured, saveMacroObservations }) => {
    const calls: {table: string; rows: unknown[]; conflict: unknown}[] = [];
    globalThis.__macroStoreClientFactory = (url, key, options) => {
      assert.equal(url, 'https://example.supabase.co');
      assert.equal(key, 'fixture-secret');
      assert.deepEqual(options.auth, { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false });
      return { from: (table: string) => ({ upsert: async (rows: unknown[], conflict: unknown) => {
        calls.push({ table, rows, conflict });
        return { error: null };
      } }) };
    };
    assert.equal(isConfigured(), true);
    const records = [1, 2, 3].map((value) => ({
      family: 'macro', series: 'GDP', timestamp: `2026-04-0${value}T00:00:00.000Z`, value,
    }));
    const result = await saveMacroObservations(records, { batchSize: 2, table: 'macro_fixture' });
    assert.equal(result.written, 3);
    assert.deepEqual(calls.map(({ table, rows, conflict }) => [table, rows.length, conflict]), [
      ['macro_fixture', 2, { onConflict: 'revision_id' }],
      ['macro_fixture', 1, { onConflict: 'revision_id' }],
    ]);
  });
});

test('rejects invalid as-of timestamps', async (t) => {
  await withIsolatedStore(t, {}, ({ selectMacroObservationsAsOf }) => {
    assert.throws(() => selectMacroObservationsAsOf([], 'invalid'), { name: 'TypeError', message: 'asOf must be a valid timestamp' });
  });
});

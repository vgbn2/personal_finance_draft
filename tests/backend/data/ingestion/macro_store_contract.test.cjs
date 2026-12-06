const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const REPO_ROOT = path.resolve(__dirname, '../../../..');

async function withStubbedSupabaseClient(t, run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'macro-store-contract-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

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
    const dest = path.join(root, file);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(path.join(REPO_ROOT, file), dest);
  }

  const calls = [];
  globalThis.__macroStoreContractFactory = () => ({
    from: (table) => ({
      upsert: async (rows, options) => {
        calls.push({ table, rows, options });
        return { error: null };
      },
    }),
  });

  const pkgDir = path.join(root, 'node_modules/@supabase/supabase-js');
  await fs.mkdir(pkgDir, { recursive: true });
  await fs.writeFile(path.join(pkgDir, 'package.json'), '{"main":"index.cjs"}');
  await fs.writeFile(
    path.join(pkgDir, 'index.cjs'),
    'exports.createClient = (...args) => globalThis.__macroStoreContractFactory(...args);\n',
  );

  const envSnapshot = {
    SOVEREIGN_SKIP_DOTENV: process.env.SOVEREIGN_SKIP_DOTENV,
    SOVEREIGN_SUPABASE_URL: process.env.SOVEREIGN_SUPABASE_URL,
    SOVEREIGN_SUPABASE_SECRET_KEY: process.env.SOVEREIGN_SUPABASE_SECRET_KEY,
    SOVEREIGN_SUPABASE_SERVICE_ROLE_KEY: process.env.SOVEREIGN_SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };

  for (const key of Object.keys(envSnapshot)) {
    delete process.env[key];
  }
  process.env.SOVEREIGN_SKIP_DOTENV = '1';
  process.env.SOVEREIGN_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SOVEREIGN_SUPABASE_SECRET_KEY = 'service-role-secret';

  try {
    const modulePath = path.join(root, 'backend/data/storage/macro_store.ts');
    const store = await import(`${pathToFileURL(modulePath).href}?contract=${Date.now()}-${Math.random()}`);
    return await run({ ...store, calls });
  } finally {
    delete globalThis.__macroStoreContractFactory;
    for (const [key, value] of Object.entries(envSnapshot)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('macro store normalizes mixed macro units into a canonical unitless feature', async (t) => {
  await withStubbedSupabaseClient(t, async ({ normalizeMacroObservation, signedLog1p, buildMacroObservationRows }) => {
    const cpi = {
      family: 'macro',
      series: 'CPI',
      series_id: 'CPIAUCSL',
      source: 'fred',
      timestamp: '2026-04-01T00:00:00.000Z',
      value: 332.407,
    };
    const adp = {
      family: 'macro',
      series: 'ADP',
      series_id: 'ADPWNUSNERSA',
      source: 'fred',
      timestamp: '2026-03-14T00:00:00.000Z',
      value: 132295000,
    };

    const normalizedCpi = normalizeMacroObservation(cpi);
    const normalizedAdp = normalizeMacroObservation(adp);

    assert.equal(normalizedCpi.unit, 'index_points');
    assert.equal(normalizedAdp.unit, 'count');
    assert.equal(normalizedCpi.normalization_method, 'signed_log1p');
    assert.equal(normalizedCpi.normalized_value, signedLog1p(332.407));
    assert.equal(normalizedAdp.normalized_value, signedLog1p(132295000));

    const rows = buildMacroObservationRows([
      cpi,
      adp,
      {
        family: 'reserves',
        source: 'worldbank',
        country_code: 'USA',
        indicator: 'FI.RES.TOTL.CD',
        timestamp: '2025-01-01T00:00:00.000Z',
        value: 1.5,
      },
    ]);

    assert.equal(rows.length, 2);
    assert.equal(rows[0].series, 'CPI');
    assert.equal(rows[1].series, 'ADP');
    assert.equal(rows[0].observed_at, '2026-04-01T00:00:00.000Z');
  });
});

test('macro store writes canonical rows to Supabase in one batch', async (t) => {
  await withStubbedSupabaseClient(t, async ({ saveMacroObservations, calls }) => {
    const result = await saveMacroObservations([
      {
        family: 'macro',
        series: 'CPI',
        series_id: 'CPIAUCSL',
        source: 'fred',
        timestamp: '2026-04-01T00:00:00.000Z',
        value: 332.407,
      },
      {
        family: 'macro',
        series: 'ADP',
        series_id: 'ADPWNUSNERSA',
        source: 'fred',
        timestamp: '2026-03-14T00:00:00.000Z',
        value: 132295000,
      },
    ]);

    assert.equal(result.configured, true);
    assert.equal(result.skipped, false);
    assert.equal(result.written, 2);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].table, 'macro_observations');
    assert.equal(calls[0].options.onConflict, 'revision_id');
    assert.equal(calls[0].rows.length, 2);
    assert.equal(calls[0].rows[0].unit, 'index_points');
    assert.equal(calls[0].rows[1].unit, 'count');
  });
});

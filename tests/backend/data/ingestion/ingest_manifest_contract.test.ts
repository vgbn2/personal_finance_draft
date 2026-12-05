const test = require('node:test');
const assert = require('node:assert/strict');
const fsPromises = require('node:fs/promises');
const { syncBuiltinESMExports } = require('node:module');

// Original tests/scripts/data/ingest/ingest_manifest_contract.test.js contracts.
// ESM uses shared module bindings rather than clearing the CommonJS cache.
const previousSkipDotenv = process.env.SOVEREIGN_SKIP_DOTENV;
process.env.SOVEREIGN_SKIP_DOTENV = '1';
type AnyRecord = Record<string, any>;
let manifests: AnyRecord;
let ingest: AnyRecord;
try {
  manifests = require('../../../../backend/scripts/data_ops/ingest_market_data/manifests.ts');
  ingest = require('../../../../backend/scripts/data_ops/ingest_market_data/index.ts');
} finally {
  if (previousSkipDotenv === undefined) delete process.env.SOVEREIGN_SKIP_DOTENV;
  else process.env.SOVEREIGN_SKIP_DOTENV = previousSkipDotenv;
}
const UNIMPLEMENTED_FAMILIES = [
  ['pmi', 'spglobal'],
  ['flight', 'opensky'],
  ['crypto_tx', 'blockchair'],
  ['holdings', 'sec'],
  ['onchain', 'blockchair'],
  ['breadth', 'yahoo'],
] as const;
type ProviderError = Error & { code: string; provider: string; family: string };
type Config = AnyRecord;

test('enabled placeholder ingest families fail explicitly instead of returning empty records', async () => {
  for (const [familyId, provider] of UNIMPLEMENTED_FAMILIES) {
    const family = manifests.FAMILIES_MANIFEST.find((entry: AnyRecord) => entry.id === familyId);
    assert.ok(family, `expected family manifest for ${familyId}`);
    assert.deepEqual(family.availability, { status: 'not_implemented', provider });
    assert.deepEqual(manifests.getIngestFamilyAvailability(familyId), {
      available: false,
      family: familyId,
      status: 'not_implemented',
      provider,
    });
    await assert.rejects(
      () => family.fetcher(provider, 'sample', ['1d'], {} as Config, {}),
      (error: unknown) => {
        const providerError = error as ProviderError;
        assert.equal(providerError.code, 'not_implemented');
        assert.equal(providerError.provider, provider);
        assert.equal(providerError.family, familyId);
        assert.match(providerError.message, /not implemented/);
        return true;
      },
      `${familyId} must reject with not_implemented`,
    );
  }
});

test('removed Kalshi history exports stay absent and history dispatch fails visibly', async () => {
  for (const api of [manifests, ingest]) {
    assert.equal(Object.hasOwn(api, 'fetchKalshiHistoricalMarkets'), false);
    assert.equal(Object.hasOwn(api, 'fetchKalshiHistoricalCandlesticks'), false);
  }
  assert.equal(typeof ingest.fetchKalshiPredictionMarket, 'function');
  assert.equal(typeof ingest.fetchPolymarketHistoricalPrices, 'function');
  const prediction = manifests.FAMILIES_MANIFEST.find((entry: AnyRecord) => entry.id === 'prediction_market');
  await assert.rejects(
    () => prediction!.fetcher('kalshi', 'event', ['1d'], {} as Config, { historyDays: 30 }),
    (error: unknown) => (error as ProviderError).code === 'not_implemented' && (error as ProviderError).provider === 'kalshi',
  );
});

test('ingestMarketData dry-run returns a read-only plan before provider fetch and persistence', async () => {
  const originalWriteFile = fsPromises.writeFile;
  const originalMkdir = fsPromises.mkdir;
  const writeCalls: string[] = [];
  const mkdirCalls: string[] = [];
  fsPromises.writeFile = async (filePath: unknown) => {
    writeCalls.push(String(filePath));
    throw new Error(`dry-run attempted writeFile: ${filePath}`);
  };
  fsPromises.mkdir = async (dirPath: unknown) => {
    mkdirCalls.push(String(dirPath));
    throw new Error(`dry-run attempted mkdir: ${dirPath}`);
  };
  syncBuiltinESMExports();
  try {
    const snapshot = await ingest.ingestMarketData({ family: 'pmi', dryRun: true });
    assert.equal(snapshot.mode, 'dry_run');
    assert.equal(snapshot.dry_run, true);
    assert.equal(snapshot.sources.length, 0);
    assert.equal(snapshot.errors.length, 0);
    assert.ok(snapshot.dry_run_plan);
    assert.equal(snapshot.dry_run_plan.target_family, 'pmi');
    assert.equal(snapshot.dry_run_plan.planned_fetches, 0);
    assert.deepEqual(snapshot.dry_run_plan.families.map((family: AnyRecord) => ({
      family: family.family,
      available: family.available,
      reason: family.reason,
      planned_fetches: family.planned_fetches,
    })), [{
      family: 'pmi',
      available: false,
      reason: 'not_implemented',
      planned_fetches: 0,
    }]);
    assert.equal(writeCalls.length, 0, 'dry-run must not write cache snapshots');
    assert.equal(mkdirCalls.length, 0, 'dry-run must not create cache directories');
    assert.ok(snapshot.provider_checks.some((check: Record<string, any>) =>
      check.family === 'pmi' &&
      check.provider === 'spglobal' &&
      check.status === 'skipped' &&
      check.reason === 'not_implemented'
    ));
    assert.ok(snapshot.provider_checks.some((check: Record<string, any>) => check.reason === 'dry_run'));
  } finally {
    fsPromises.writeFile = originalWriteFile;
    fsPromises.mkdir = originalMkdir;
    syncBuiltinESMExports();
  }
});

test('direct unavailable-family ingest fails before provider or persistence work', async () => {
  const originalWriteFile = fsPromises.writeFile;
  const originalMkdir = fsPromises.mkdir;
  const writeCalls: string[] = [];
  const mkdirCalls: string[] = [];
  fsPromises.writeFile = async (filePath: unknown) => {
    writeCalls.push(String(filePath));
    throw new Error(`unavailable ingest attempted writeFile: ${filePath}`);
  };
  fsPromises.mkdir = async (dirPath: unknown) => {
    mkdirCalls.push(String(dirPath));
    throw new Error(`unavailable ingest attempted mkdir: ${dirPath}`);
  };
  syncBuiltinESMExports();
  try {
    const snapshot = await ingest.ingestMarketData({ family: 'pmi' });
    assert.equal(snapshot.mode, 'not_implemented');
    assert.equal(snapshot.sources.length, 0);
    assert.equal(snapshot.errors.length, 1);
    assert.deepEqual(snapshot.errors[0], {
      code: 'not_implemented',
      family: 'pmi',
      provider: 'spglobal',
      message: 'spglobal pmi provider is not implemented',
    });
    assert.equal(writeCalls.length, 0);
    assert.equal(mkdirCalls.length, 0);
  } finally {
    fsPromises.writeFile = originalWriteFile;
    fsPromises.mkdir = originalMkdir;
    syncBuiltinESMExports();
  }
});

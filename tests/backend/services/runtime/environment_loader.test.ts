const { pathToFileURL: __pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { fileURLToPath } = require('node:url');

const targetRoot = path.resolve(path.dirname(fileURLToPath(__pathToFileURL(__filename).href)), '../../../..');
const runtimeDir = path.join(targetRoot, 'backend/services/runtime');

async function createRuntimeFixture(): Promise<string> {
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'runtime-env-'));
  await mkdir(path.join(fixtureRoot, 'backend/services/runtime'), { recursive: true });
  await mkdir(path.join(fixtureRoot, 'backend/data/providers'), { recursive: true });
  await mkdir(path.join(fixtureRoot, 'configs/system'), { recursive: true });
  for (const name of ['env.ts', 'env_pipeline.ts', 'environment_manifest.ts', 'paths.ts', 'config_loader.ts']) {
    await writeFile(path.join(fixtureRoot, 'backend/services/runtime', name), await readFile(path.join(runtimeDir, name)));
  }
  await writeFile(path.join(fixtureRoot, 'backend/data/providers/common.ts'), await readFile(path.join(targetRoot, 'backend/data/providers/common.ts')));
  await writeFile(path.join(fixtureRoot, 'configs/system/environment_manifest.json'), await readFile(path.join(targetRoot, 'configs/system/environment_manifest.json')));
  return fixtureRoot;
}

test('dotenv paths honor explicit selection, preserve overrides and parse values', async () => {
  const fixtureRoot = await createRuntimeFixture();
  try {
  const { collectEnvPaths, loadLocalEnv } = await import(`${path.join(fixtureRoot, 'backend/services/runtime/env.ts')}?fixture=${Date.now()}`);
  const environment: Record<string, string | undefined> = { SOVEREIGN_ENV_FILE: '/fixture/selected.env', SHARED: 'process' };
  const files: Record<string, string> = {
    '/fixture/selected.env': 'SELECTED=one\nQUOTED="two\\nlines"\n',
    '/fixture/.env.local': 'LOCAL=must-not-load\nSHARED=local\n',
    '/fixture/.env': 'DEFAULT=must-not-load\nSHARED=default\n',
  };
  const options = {
    environment,
    defaultEnvPath: '/fixture/.env',
    envLocalPath: '/fixture/.env.local',
    fs: {
      existsSync: (file: string) => Object.hasOwn(files, file),
      readFileSync: (file: string) => files[file] ?? '',
    },
  };
  assert.deepEqual(collectEnvPaths('/fixture/.env', options), ['/fixture/selected.env']);
  assert.deepEqual(loadLocalEnv('/fixture/.env', options), { SELECTED: 'one', QUOTED: 'two\nlines' });
  assert.equal(environment.SHARED, 'process');
  assert.equal(environment.LOCAL, undefined);
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

test('real copied modules resolve the copied manifest without reading user dotenv files', async () => {
  const fixtureRoot = await createRuntimeFixture();
  try {
    const manifestModule = await import(`${path.join(fixtureRoot, 'backend/services/runtime/environment_manifest.ts')}?fixture=${Date.now()}`);
    const manifest = manifestModule.loadEnvironmentManifest();
    assert.equal(manifest.schema_version, 3);
    assert.ok(manifest.entries.length >= 60);
    const parent = {
      PATH: '/usr/bin',
      FRED_API_KEY: 'provider-secret-placeholder',
      POLYMARKET_PRIVATE_KEY: 'execution-secret-placeholder',
      SOVEREIGN_TRADE_PIN: 'pin-placeholder',
      SOVEREIGN_MOCK: 'true',
      UNCLASSIFIED_TEST_VALUE: 'must-not-pass',
    };
    const account = manifestModule.buildChildEnvironment(parent, 'gateway_account', { profile: 'developer' });
    assert.equal(account.POLYMARKET_PRIVATE_KEY, 'execution-secret-placeholder');
    assert.equal(account.FRED_API_KEY, undefined);
    assert.equal(account.SOVEREIGN_TRADE_PIN, undefined);
    assert.equal(account.UNCLASSIFIED_TEST_VALUE, undefined);
    assert.equal(manifestModule.buildChildEnvironment(parent, 'execution', { profile: 'developer' }).SOVEREIGN_MOCK, undefined);
    assert.throws(() => manifestModule.buildChildEnvironment(parent, 'gateway_account', {
      profile: 'developer', overrides: { SOVEREIGN_EXECUTION_AUTHORIZED: 'true' },
    }), /environment_override_not_allowed/);

    const pipeline = await import(`${path.join(fixtureRoot, 'backend/services/runtime/env_pipeline.ts')}?fixture=${Date.now()}`);
    assert.equal(pipeline.exportMaskedEnv({ ALPACA_SECRET_KEY: 'do-not-show' }).ALPACA_SECRET_KEY, '***MASKED***');
    assert.equal(pipeline.verifyCredential('API_KEY', 'your_api_key_here').reason, 'placeholder_credential');
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});

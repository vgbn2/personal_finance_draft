import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const userSettings = require(path.join(REPO_ROOT, 'backend/services/runtime/user_settings.ts'));
const runtime = require(path.join(REPO_ROOT, 'backend/services/runtime/runtime.ts'));
const intervalPolicy = require(path.join(REPO_ROOT, 'backend/services/runtime/interval_policy.ts'));
const deploymentProfile = require(path.join(REPO_ROOT, 'backend/services/runtime/deployment_profile.ts'));
const runtimePolicy = require(path.join(REPO_ROOT, 'backend/services/runtime/runtime_policy.ts'));
const secrets = require(path.join(REPO_ROOT, 'backend/services/runtime/secrets.ts'));

test('user_settings + runtime: defaults clone, symbol normalization, persistence, and featureGate', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-settings-user-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const defaults = userSettings.cloneDefaultSettings();
  assert.ok(Array.isArray(defaults.favorite_symbols));
  defaults.favorite_symbols.push('MUTATED');
  assert.ok(!userSettings.DEFAULTS.favorite_symbols.includes('MUTATED'));

  const normalized = userSettings.normalizeFavoriteSymbols([' btc ', 'AAPL', 'btc', '']);
  assert.deepEqual(normalized, ['BTC', 'AAPL']);

  const settingsPath = path.join(tmpDir, 'user_settings.json');
  userSettings.persistSettings(
    {
      ...userSettings.cloneDefaultSettings(),
      favorite_symbols: ['ETH', 'eth', 'SPY'],
      feature_flags: {
        ...userSettings.DEFAULTS.feature_flags,
        trading_enabled: false,
      },
    },
    settingsPath,
  );
  const loaded = userSettings.loadSettings(settingsPath);
  assert.deepEqual(loaded.favorite_symbols, ['ETH', 'SPY']);

  const blocked = runtime.featureGate('trading_enabled', { settingsPath, surface: 'test' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.enabled, false);
  assert.equal(blocked.flag, 'trading_enabled');

  const layout = runtime.layoutConfig({ settings: loaded });
  assert.equal(layout.name, 'default');
  assert.equal(typeof layout.selectPageSize, 'number');
  const formatted = runtime.formatTimeForSettings('2026-01-01T12:00:00Z', { settings: loaded });
  assert.equal(typeof formatted, 'string');
  assert.ok(formatted.length > 0);
});

test('interval_policy + deployment_profile + runtime_policy: deterministic policy resolution', () => {
  const globalInterval = intervalPolicy.resolveBotInterval({});
  assert.equal(globalInterval.effective_interval_min, intervalPolicy.GLOBAL_BOT_INTERVAL_MIN);

  const personalInterval = intervalPolicy.resolveBotInterval({
    requestedMinutes: 0.5,
  });
  assert.equal(personalInterval.effective_interval_min, intervalPolicy.GLOBAL_BOT_INTERVAL_MIN);
  assert.equal(personalInterval.constrained_by, 'global');

  const adminInterval = intervalPolicy.resolveBotInterval({
    requestedMinutes: 2,
    env: { SOVEREIGN_ADMIN_BOT_INTERVAL_MIN: '10' },
  });
  assert.equal(adminInterval.effective_interval_min, 10);
  assert.equal(adminInterval.constrained_by, 'admin');

  const profile = deploymentProfile.resolveDeploymentProfile('developer');
  assert.equal(profile.ok, true);
  assert.equal(profile.effective_profile, 'developer');
  assert.equal(deploymentProfile.serviceAllowed('developer', 'web'), true);

  const validation = deploymentProfile.validateDeploymentProfile('developer', {
    requireWriter: true,
  });
  assert.equal(validation.ok, false);
  assert.equal(validation.reason, 'deployment_profile_has_no_canonical_writer');

  const policyA = runtimePolicy.resolveRuntimePolicy({ env: {} });
  const policyB = runtimePolicy.resolveRuntimePolicy({ env: {} });
  assert.equal(policyA.paper, true);
  assert.equal(policyA.can_execute, false);
  assert.ok(Array.isArray(policyA.blocking_reasons) && policyA.blocking_reasons.length > 0);
  assert.equal(runtimePolicy.policyFingerprint(policyA), runtimePolicy.policyFingerprint(policyB));
});

test('secrets: schema validation, atomic 0600 write/redaction, and AES-256-GCM vault roundtrip', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-settings-secrets-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const schema = secrets.loadEnvSchema();
  assert.ok(schema.allowedKeys.size > 0);
  assert.ok(schema.allowedKeys.has('MT5_BRIDGE_PORT'));

  const batch = secrets.parseBatchInput('MT5_BRIDGE_PORT=8282\nSOVEREIGN_DISABLE_MT5_AUTO_PATH=false');
  assert.equal(batch.length, 2);

  const validRes = secrets.validateSecretsBatch(batch, schema);
  assert.equal(validRes.ok, true, `Unexpected validation errors: ${validRes.errors.join('; ')}`);

  const invalidRes = secrets.validateSecretsBatch([['UNKNOWN_FORBIDDEN_KEY', '123']], schema);
  assert.equal(invalidRes.ok, false);
  assert.ok(invalidRes.errors.length === 1);

  const envFile = path.join(tmpDir, '.env.test');
  const writeRes = secrets.writeSecrets([['MT5_BRIDGE_PORT', '8282']], envFile);
  assert.equal(writeRes.ok, true);
  assert.equal(writeRes.mode, '0600');
  const stat = fs.statSync(envFile);
  assert.equal(stat.mode & 0o777, 0o600);

  const listed = secrets.listSecrets(envFile);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].key, 'MT5_BRIDGE_PORT');
  assert.equal(listed[0].set, true);
  assert.notEqual(listed[0].value, '8282');

  const vaultFile = path.join(tmpDir, 'secrets.vault');
  await assert.rejects(
    () => secrets.encryptSecretsVault('MT5_BRIDGE_PORT=8282', 'short', vaultFile),
    /ERR_VAULT_WEAK_PASSWORD/,
  );

  const encRes = await secrets.encryptSecretsVault(
    'MT5_BRIDGE_PORT=8282',
    'strong-test-passphrase-123',
    vaultFile,
  );
  assert.equal(encRes.ok, true);
  const decrypted = await secrets.decryptSecretsVault('strong-test-passphrase-123', vaultFile);
  assert.equal(decrypted, 'MT5_BRIDGE_PORT=8282');
});

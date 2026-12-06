const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { EXPECTED_COMPOSE_SERVICES, loadEnvironmentManifest, MANIFEST_PATH, validateComposeServiceEnvironment } = require('../../../../backend/services/runtime/environment_manifest.ts');

test('environment manifest preserves schema, surface boundaries, and execution isolation', () => {
  const manifest = loadEnvironmentManifest();
  assert.equal(manifest.schema_version, 3);
  assert.ok(manifest.entries.length >= 60);
  assert.deepEqual(Object.keys(manifest.compose_services).sort(), [...EXPECTED_COMPOSE_SERVICES]);
  assert.equal(manifest.entries.some((entry: Record<string, any>) => entry.frontend_exposure && entry.sensitivity !== 'public'), false);
  assert.equal(manifest.entries.some((entry: Record<string, any>) => entry.environment_class === 'execution' && (
    entry.central_copy || entry.profiles.includes('central-host') || entry.profiles.includes('client') || entry.frontend_exposure
  )), false);

  for (const serviceName of EXPECTED_COMPOSE_SERVICES) {
    const service = manifest.compose_services[serviceName]!;
    if (!service) throw new Error(`missing manifest service: ${serviceName}`);
    assert.ok(service.forbidden_environment_classes.includes('execution'), serviceName);
    assert.equal(service.fixed_overrides.LIVE_TRADING, 'false');
    assert.equal(service.fixed_overrides.SOVEREIGN_EXECUTION_AUTHORIZED, 'false');
    const validEnvironment = Object.fromEntries([
      ...service.required_keys,
      ...service.optional_keys,
      ...service.defaulted_keys,
    ].map((name) => [name, `${name}-fixture`]));
    assert.equal(validateComposeServiceEnvironment(serviceName, validEnvironment).ok, true, serviceName);
  }
});

test('compose environment validation reports names only for missing, forbidden, and unknown inputs', () => {
  const manifest = loadEnvironmentManifest();
  const service = manifest.compose_services.web!;
  const validEnvironment = Object.fromEntries([
    ...service.required_keys,
    ...service.optional_keys,
    ...service.defaulted_keys,
  ].map((name) => [name, `${name}-fixture`]));
  const result = validateComposeServiceEnvironment('web', {
    ...validEnvironment,
    SOVEREIGN_TRADE_PIN: 'fixture-secret-not-returned',
    UNKNOWN_SERVICE_KEY: 'fixture-unknown-not-returned',
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.forbidden_keys, ['SOVEREIGN_TRADE_PIN']);
  assert.deepEqual(result.unknown_keys, ['UNKNOWN_SERVICE_KEY']);
  assert.doesNotMatch(JSON.stringify(result), /fixture-secret|fixture-unknown/);
  assert.throws(() => validateComposeServiceEnvironment('unknown', {}), /unknown compose service/);
});

test('manifest rejects unsupported versions and unsafe execution profile exposure', () => {
  const source = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Record<string, unknown>;
  const load = (value: unknown) => loadEnvironmentManifest({
    path: '/tmp/manifest-fixture.json',
    readFileSync: (_path: string, _encoding: BufferEncoding) => JSON.stringify(value),
  });
  assert.throws(() => load({ ...source, schema_version: 2 }), /unsupported_environment_manifest/);
  const groups = source.groups as Array<Record<string, unknown>>;
  const changed = groups.map((group, groupIndex) => groupIndex === 0 ? {
    ...group,
    members: (group.members as unknown[]).map((member, memberIndex) => memberIndex === 0 ? {
      ...(typeof member === 'string' ? { name: member } : member as Record<string, unknown>),
      environment_class: 'execution',
      profiles: ['central-host'],
      allowed_surfaces: ['execution'],
    } : member),
  } : group);
  assert.throws(() => load({ ...source, groups: changed }), /execution environment entry crosses a forbidden profile/);
});

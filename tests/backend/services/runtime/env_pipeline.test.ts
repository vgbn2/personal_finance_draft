const assert = require('node:assert/strict');
const test = require('node:test');
const { exportMaskedEnv, sanitizeEnv, validateEnv, verifyCredential } = require('../../../../backend/services/runtime/env_pipeline.ts');

test('environment pipeline keeps projection and masking boundaries fail-closed', () => {
  const input = {
    PATH: '/usr/bin',
    FRED_API_KEY: 'fixture-provider-secret',
    POLYMARKET_PRIVATE_KEY: 'fixture-execution-secret',
    SOVEREIGN_EXECUTION_AUTHORIZED: 'true',
    UNKNOWN_RUNTIME_KEY: 'must-not-pass',
  };
  const sanitized = sanitizeEnv(input, 'default_cli', { profile: 'developer' });
  assert.equal(sanitized.PATH, '/usr/bin');
  assert.equal(sanitized.FRED_API_KEY, 'fixture-provider-secret');
  assert.equal(sanitized.POLYMARKET_PRIVATE_KEY, undefined);
  assert.equal(sanitized.SOVEREIGN_EXECUTION_AUTHORIZED, undefined);
  assert.equal(sanitized.UNKNOWN_RUNTIME_KEY, undefined);
  assert.equal(exportMaskedEnv(input).FRED_API_KEY, '***MASKED***');
  assert.equal(exportMaskedEnv(input).PATH, '/usr/bin');
  assert.deepEqual(validateEnv({}, 'default_cli').missing, []);
  assert.deepEqual(verifyCredential('API_KEY', 'your_api_key_here'), { valid: false, reason: 'placeholder_credential' });
  assert.deepEqual(verifyCredential('API_KEY', 'fixture-valid-value'), { valid: true, reason: null });
});

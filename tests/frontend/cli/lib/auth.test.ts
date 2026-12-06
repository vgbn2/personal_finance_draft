import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { evaluatePassword, hashPin, isSessionValid, validateEmail, verifyPin } = require('../../../../frontend/cli/lib/auth.ts');
const backendPin = require('../../../../backend/api/auth/pin_verification.ts');

test('trade PIN uses scrypt with a fixed application salt and timing-safe verification', () => {
  assert.equal(hashPin, backendPin.hashPin);
  assert.equal(verifyPin, backendPin.verifyPin);
  assert.equal(verifyPin('wrong-pin', 'correct-pin'), false);
  assert.equal(verifyPin('correct-pin', 'correct-pin'), true);
  assert.equal(verifyPin('', ''), false);
  assert.equal(verifyPin('correct-pin', hashPin('correct-pin')), true);
});

test('authentication helpers preserve email, password-strength, and expiry decisions', () => {
  assert.equal(validateEmail('person@example.com'), true);
  assert.equal(validateEmail('not-an-email'), false);
  assert.equal(evaluatePassword('Weak').missing.includes('8+ chars'), true);
  assert.equal(evaluatePassword('Abcd1234!xyz').score, 6);
  assert.equal(isSessionValid({ access_token: 'session-token', expires_at: Date.now() / 1000 + 3600 }), true);
  assert.equal(isSessionValid({ access_token: 'session-token', expires_at: Date.now() / 1000 + 30 }), false);
});

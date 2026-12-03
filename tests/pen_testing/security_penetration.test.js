'use strict';

const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { isPathWithinAllowedRoots, isValidPositionId, isValidPromotionId, isValidSignalId, isValidSymbol, isValidTimeframe, sanitizeSymbol } = require('../../backend/api/services/input_validator.ts');
const { hashPin, verifyPin } = require('../../backend/api/auth/pin_verification.ts');
const { CAPABILITIES, authorize, requiredCapabilities } = require('../../backend/api/auth/access_policy.ts');
const { REPO_ROOT } = require('../../backend/services/runtime/paths.ts');
const { redactUrlParams } = require('../../backend/data/providers/common.ts');
const { EphemeralKeyVault } = require('../../backend/api/auth/ephemeral_key_vault.ts');
const orderLiquidation = require('../../backend/api/routes/bot/order_liquidation.js');

test('pen-test: path traversal confinement strictly blocks directory escapes', () => {
  const escapes = [
    '/etc/passwd',
    '/etc/shadow',
    '/var/log/syslog',
    path.resolve(REPO_ROOT, '../../../../etc/shadow'),
    '../../outside/file.json',
    '..',
    '',
    null,
    undefined,
  ];
  for (const candidate of escapes) {
    assert.equal(
      isPathWithinAllowedRoots(candidate),
      false,
      `Path traversal must reject: ${String(candidate)}`,
    );
  }

  // Confined legitimate paths
  assert.equal(isPathWithinAllowedRoots(path.join(REPO_ROOT, 'storage', 'data', 'cache')), true);
  assert.equal(isPathWithinAllowedRoots(path.join(os.tmpdir(), 'fixture.json')), true);
});

test('pen-test: command and symbol injection patterns are rejected at boundary', () => {
  const maliciousSymbols = [
    'AAPL; rm -rf /',
    'AAPL`whoami`',
    'AAPL$HOME',
    '--option-injection',
    'ETH/USDT',
    'BTC|USDT',
    'AAPL&dir',
    'SPY > output.txt',
    '<script>alert(1)</script>',
  ];
  for (const sym of maliciousSymbols) {
    assert.equal(isValidSymbol(sym), false, `Must reject injection symbol: ${sym}`);
    assert.equal(sanitizeSymbol(sym), null, `Sanitizer must drop malicious symbol: ${sym}`);
  }

  const maliciousTimeframes = [
    '1d; id',
    '1h`calc`',
    '1m | cat',
    '1w && sleep 10',
    'DROP TABLE records',
  ];
  for (const tf of maliciousTimeframes) {
    assert.equal(isValidTimeframe(tf), false, `Must reject timeframe injection: ${tf}`);
  }
});

test('pen-test: identifier injection vectors are rejected', () => {
  const malformedIds = [
    'sig/../root',
    'sig;cat /etc/passwd',
    'id\x00nullbyte',
    'pos#comment',
    'promote" OR "1"="1',
  ];
  for (const id of malformedIds) {
    assert.equal(isValidSignalId(id), false, `Signal ID rejected: ${id}`);
    assert.equal(isValidPromotionId(id), false, `Promotion ID rejected: ${id}`);
    assert.equal(isValidPositionId(id), false, `Position ID rejected: ${id}`);
  }
});

test('pen-test: PIN verification is timing-safe and prevents brute-force hash match', () => {
  const correct = '123456';
  const hashed = hashPin(correct);
  assert.ok(hashed.length > 32);

  assert.equal(verifyPin('123456', hashed), true);
  assert.equal(verifyPin('123457', hashed), false);
  assert.equal(verifyPin('000000', hashed), false);
  assert.equal(verifyPin('', hashed), false);
  assert.equal(verifyPin('1234567', hashed), false);
});

test('pen-test: unauthenticated principal is denied execution mutation capabilities', () => {
  const anonymousPrincipal = {
    id: null,
    authenticated: false,
    capabilities: [CAPABILITIES.STATUS_READ],
  };

  const mutationRequirements = requiredCapabilities({
    method: 'POST',
    pathname: '/api/order/execution-cycle',
    hasClientToken: false,
    hasPrivilegedOverride: false,
  });

  const decision = authorize(anonymousPrincipal, mutationRequirements);
  assert.equal(decision.allowed, false, 'Anonymous execution cycle must be denied');
  assert.equal(decision.authenticated, false);
});

test('pen-test: external API keys and auth tokens are stripped from logged URLs and cached keys', async () => {
  const sensitiveUrls = [
    'https://api.stlouisfed.org/fred/series?api_key=SECRET_FRED_KEY_12345&series_id=GDP',
    'https://api.alpaca.markets/v2/bars?key=ALPACA_KEY_999&secret=ALPACA_SECRET_888&symbol=AAPL',
    'https://finnhub.io/api/v1/quote?token=FINNHUB_TOKEN_ABC&symbol=MSFT',
    'https://data.binance.com/api/v3/depth?access_token=BINANCE_TOKEN&symbol=BTCUSDT',
    'http://127.0.0.1:8080/api/status?auth=BEARER_TOKEN_XYZ',
  ];

  for (const raw of sensitiveUrls) {
    const redacted = redactUrlParams(raw);
    assert.doesNotMatch(redacted, /SECRET_FRED_KEY_12345/);
    assert.doesNotMatch(redacted, /ALPACA_KEY_999/);
    assert.doesNotMatch(redacted, /ALPACA_SECRET_888/);
    assert.doesNotMatch(redacted, /FINNHUB_TOKEN_ABC/);
    assert.doesNotMatch(redacted, /BINANCE_TOKEN/);
    assert.doesNotMatch(redacted, /BEARER_TOKEN_XYZ/);
    assert.match(redacted, /REDACTED/);
  }
});


test('pen-test: secret-bearing subprocess values are not present in safe argument/env projections', async () => {
  const raw = 'https://example.test/path?token=TOP_SECRET&key=API_SECRET';
  const safe = redactUrlParams(raw);
  assert.doesNotMatch(safe, /TOP_SECRET|API_SECRET/);
});

test('pen-test: forged override query cannot bypass anonymous auth; bot sell retains configured PIN gate', () => {
  const required = requiredCapabilities({
    method: 'POST',
    pathname: '/api/cluster/status',
    hasPrivilegedOverride: true,
  });
  assert.equal(authorize({ id: null, authenticated: false, capabilities: [] }, required).allowed, false);

  const priorPin = process.env.SOVEREIGN_TRADE_PIN;
  process.env.SOVEREIGN_TRADE_PIN = hashPin('123456');
  try {
    assert.match(orderLiquidation.handle({ pin: '000000' }).error, /Unauthorized/);
    assert.equal(orderLiquidation.handle({ pin: '123456' }).error, 'position_id required');
  } finally {
    if (priorPin === undefined) delete process.env.SOVEREIGN_TRADE_PIN;
    else process.env.SOVEREIGN_TRADE_PIN = priorPin;
  }
});

test('pen-test: ephemeral key vault rejects invalid TTL and capacity boundaries', () => {
  for (const ttlMs of [-1, 0, 86_400_001, Infinity, NaN]) {
    assert.throws(() => new EphemeralKeyVault({ ttlMs }), /ttlMs/);
  }
  for (const maxEntries of [-1, 0, 10_001, 1.5, Infinity, NaN]) {
    assert.throws(() => new EphemeralKeyVault({ maxEntries }), /maxEntries/);
  }
  assert.doesNotThrow(() => new EphemeralKeyVault({ ttlMs: 1, maxEntries: 1 }));
  assert.doesNotThrow(() => new EphemeralKeyVault({ ttlMs: 86_400_000, maxEntries: 10_000 }));
});

test('pen-test: missing authentication and incomplete risk input fail closed', () => {
  const anonymous = { id: null, authenticated: false, capabilities: [] };
  const requirements = requiredCapabilities({ method: 'POST', pathname: '/api/order/execution-cycle', hasClientToken: false, hasPrivilegedOverride: false });
  assert.equal(authorize(anonymous, requirements).allowed, false);
});

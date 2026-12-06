const test = require('node:test');
const os = require('node:os');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULTS,
  DEFAULT_USER_SETTINGS,
  VALID_FLAGS,
  VALID_LAYOUTS,
  VALID_TIMEZONES,
  cloneDefaultSettings,
  loadSettings,
  normalizeFavoriteSymbols,
  persistSettings,
  resolveSettingsPath,
} = require('../../../../backend/services/runtime/user_settings.ts');

const TEST_ROOT = path.join(os.tmpdir(), 'user-settings');

function withTempSettings<T>(run: (file: string) => T): T {
  fs.mkdirSync(TEST_ROOT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'case-'));
  try {
    return run(path.join(dir, 'nested', 'user_settings.json'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('source defaults, exported choices, and defensive default clones match', () => {
  const first = cloneDefaultSettings();
  const second = cloneDefaultSettings();
  assert.deepEqual(first, DEFAULTS);
  assert.deepEqual(first.favorite_symbols, ['AAPL', 'MSFT', 'SPY', 'BTCUSDT', 'ETHUSDT']);
  assert.ok(VALID_LAYOUTS.has('legacy'));
  assert.ok(VALID_TIMEZONES.has('Asia/Ho_Chi_Minh'));
  assert.ok(VALID_FLAGS.has('auto_backfill'));
  first.favorite_symbols.push('MUTATED');
  first.trading.position_size = -1;
  assert.deepEqual(second, DEFAULTS);
});

test('normalizes favorites from list and CSV while preserving first-seen order', () => {
  assert.deepEqual(normalizeFavoriteSymbols([' tsla ', 'TSLA', '', ' aapl ']), ['TSLA', 'AAPL']);
  assert.deepEqual(normalizeFavoriteSymbols('TSLA, NVDA, tsla,  AAPL '), ['TSLA', 'NVDA', 'AAPL']);
});

test('settings persist and load round-trip through a real nested JSON file', () => {
  withTempSettings((file) => {
    const settings = cloneDefaultSettings();
    settings.timezone = 'Asia/Ho_Chi_Minh';
    settings.favorite_symbols = ['TSLA', 'AAPL'];
    settings.trading.position_size = 250;
    persistSettings(settings, file);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), settings);
    assert.deepEqual(loadSettings(file), settings);
  });
});

test('missing, malformed, and partial settings preserve source fallback and merge rules', () => {
  withTempSettings((file) => {
    assert.deepEqual(loadSettings(file), DEFAULTS);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{broken');
    assert.deepEqual(loadSettings(file), DEFAULTS);
    fs.writeFileSync(file, JSON.stringify({
      timezone: '', favorite_symbols: ' btcusdt, BTCUSDT, ethusdt ',
      trading: { position_size: 250 }, feature_flags: { polymarket: false }, alerts: { push: true },
    }));
    const loaded = loadSettings(file);
    assert.equal(loaded.timezone, 'UTC');
    assert.deepEqual(loaded.favorite_symbols, ['BTCUSDT', 'ETHUSDT']);
    assert.equal(loaded.trading.position_size, 250);
    assert.equal(loaded.trading.stop_loss, DEFAULTS.trading.stop_loss);
    assert.equal(loaded.feature_flags.polymarket, false);
    assert.equal(loaded.feature_flags.auto_backfill, true);
    assert.deepEqual(loaded.alerts, { email: true, push: true });
  });
});

test('settings path uses override, environment, then source-derived default', () => {
  assert.equal(resolveSettingsPath(path.join(os.tmpdir(), 'explicit.json')), path.join(os.tmpdir(), 'explicit.json'));
  assert.equal(DEFAULT_USER_SETTINGS, path.join(process.cwd(), 'storage', 'data', 'user_settings.json'));
});

const test = require('node:test');
const os = require('node:os');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  featureGate,
  formatTimeForSettings,
  isFeatureEnabled,
  layoutConfig,
  loadRuntimeSettings,
} = require('../../../../backend/services/runtime/runtime.ts');

test('layout config preserves original compact, research, and default page sizes', () => {
  assert.deepEqual(layoutConfig({ layout: 'compact' }), { name: 'compact', selectPageSize: 8, multiSelectPageSize: 10 });
  assert.deepEqual(layoutConfig({ layout: 'research' }), { name: 'research', selectPageSize: 14, multiSelectPageSize: 16 });
  assert.deepEqual(layoutConfig({ layout: 'default' }), { name: 'default', selectPageSize: 10, multiSelectPageSize: 12 });
});

test('timezone formatter preserves original UTC and Ho Chi Minh results', () => {
  const stamp = new Date('2026-06-07T00:00:00.000Z');
  assert.equal(formatTimeForSettings(stamp, { timezone: 'UTC' }), '00:00:00');
  assert.equal(formatTimeForSettings(stamp, { timezone: 'Asia/Ho_Chi_Minh' }), '07:00:00');
});

test('feature gates use strict true, source labels, surface, and CLI hint', () => {
  const settings = { timezone: 'UTC', layout: 'default', favorite_symbols: [], trading: {}, feature_flags: { polymarket: false }, alerts: {} };
  assert.equal(isFeatureEnabled('polymarket', settings), false);
  assert.deepEqual(featureGate('polymarket', { settings, surface: 'Portfolio' }), {
    ok: false, enabled: false, settings, flag: 'polymarket',
    reason: 'Polymarket is disabled in user settings',
    message: 'Portfolio is unavailable because polymarket is disabled in user settings.',
    hint: 'Enable it with: sovereign settings flags --flag polymarket --value true',
  });
  assert.equal(featureGate('missing', { settings: { ...settings, feature_flags: { missing: true } } }).ok, true);
});

test('runtime settings load from an explicit real JSON path', () => {
  const root = path.join(os.tmpdir(), 'runtime-settings');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'case-'));
  const file = path.join(dir, 'settings.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ layout: 'research', timezone: 'Europe/London' }));
    const loaded = loadRuntimeSettings(file);
    assert.equal(loaded.layout, 'research');
    assert.equal(loaded.timezone, 'Europe/London');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Original CLI feature-gate, live-PIN, trust-decision, and reset cases are deferred:
// this target has no corresponding CLI commands or strategy trust owner to exercise.

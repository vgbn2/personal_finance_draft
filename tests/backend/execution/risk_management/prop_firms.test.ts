const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  defaultStore,
  deletePropFirmProfile,
  formatPropFirmChoiceDescription,
  formatPropFirmChoiceLabel,
  formatPropFirmProfileLabel,
  getPropFirmProfileChoices,
  loadPropFirmStore,
  normalizeProfile,
  resolvePropFirmProfile,
  setActivePropFirmProfile,
  upsertPropFirmProfile,
} = require('../../../../backend/execution/risk_management/prop_firms.ts');

function withStore(run: (storePath: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prop-firm-store-'));
  try { run(path.join(root, 'prop_firms.json')); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('prop firm profiles load, persist, and resolve active profiles', () => withStore(storePath => {
  const seeded = loadPropFirmStore({ storePath });
  assert.equal(seeded.active_profile_id, 'vprop_starter_2_step');
  assert.ok(seeded.profiles.vprop_starter_2_step);

  upsertPropFirmProfile({
    id: 'custom_one_step', name: 'Custom One Step', firm: 'Acme Prop', account_type: 'one_step',
    rules: {
      max_daily_loss: 0.03, max_total_loss: 0.05, min_trading_days: 5, profit_target: 0.08,
      consistency_cap: 0.25, max_news_window_minutes: 1, allow_overnight: false,
      allow_weekend: false, allow_hedging: false, allow_ea: true,
    },
  }, { storePath });

  const persisted = loadPropFirmStore({ storePath });
  assert.ok(persisted.profiles.custom_one_step);
  assert.equal(persisted.profiles.custom_one_step.account_type, 'one_step');
  const active = setActivePropFirmProfile('custom_one_step', { storePath });
  assert.equal(active.id, 'custom_one_step');
  assert.equal(resolvePropFirmProfile('active', { storePath })?.id, 'custom_one_step');

  const choices = getPropFirmProfileChoices({ storePath });
  assert.ok(choices.some((choice: Record<string, any>) => choice.value === 'custom_one_step'));
  assert.ok(choices.some((choice: Record<string, any>) => String(choice.label).includes('[ACTIVE]')));
  assert.ok(choices.every((choice: Record<string, any>) => !String(choice.label).includes('custom_one_step')));
}));

test('legacy blank profiles normalize to usable labels', () => {
  const profile = normalizeProfile({ id: 'propfirm_one_step_one_step', name: '', firm: '', account_type: 'one_step', step_count: 1, rules: {} });
  const label = formatPropFirmProfileLabel(profile, 'vprop_starter_2_step');
  assert.equal(profile.name, 'propfirm_one_step_one_step');
  assert.equal(profile.firm, 'propfirm_one_step_one_step');
  assert.match(label, /propfirm_one_step_one_step/);
  assert.match(label, /one_step/);
});

test('prop firm choice labels stay human-readable while ids remain internal', () => {
  const profile = normalizeProfile({
    id: 'custom_two_step_evaluation_null', name: 'Two-Step Evaluation', firm: 'Custom', account_type: 'two_step',
    rules: { max_daily_loss: 0.04, max_total_loss: 0.06, min_trading_days: 4 },
  });
  assert.equal(formatPropFirmChoiceLabel(profile, profile.id), '[ACTIVE] Two-Step Evaluation | Custom');
  assert.equal(formatPropFirmChoiceDescription(profile), 'two_step | DD 4% | TD 4 | Loss 6%');
});

test('default profile set and profile-only persistence operations retain source behavior', () => withStore(storePath => {
  assert.equal(Object.keys(defaultStore().profiles).length, 5);
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  fs.writeFileSync(storePath, '{broken', 'utf8');
  assert.equal(loadPropFirmStore({ storePath }).active_profile_id, 'vprop_starter_2_step');

  upsertPropFirmProfile({ id: 'temporary_profile', firm: 'Temporary Firm', account_type: 'instant' }, { storePath });
  assert.equal(resolvePropFirmProfile('Temporary Firm', { storePath })?.id, 'temporary_profile');
  assert.equal(deletePropFirmProfile('temporary_profile', { storePath }), true);
  assert.equal(deletePropFirmProfile('temporary_profile', { storePath }), false);
  assert.equal(resolvePropFirmProfile('disabled', { storePath }), null);
}));

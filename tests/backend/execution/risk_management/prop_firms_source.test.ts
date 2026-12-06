const { pathToFileURL: __pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { createRequire } = require('node:module');
const path = require('node:path');
const { defaultProfiles, defaultStore } = require('../../../../backend/execution/risk_management/prop_firms.ts');

// Snapshot captured from the readonly source; source SHA-256: b277375a7eb356d3a99462de9ee69f144846018e08700126919b359de89a311a.
const sourceSnapshot = JSON.parse(fs.readFileSync(new URL('../../../fixtures/execution/prop_firm_defaults.json', __pathToFileURL(__filename).href), 'utf8')) as {
  source_sha256: string;
  profiles: unknown;
  store_keys: string[];
  version: number;
  active_profile_id: string;
  updated_at_is_iso_string: boolean;
};

test('raw default profile/store shapes exactly match the readonly source snapshot', () => {
  const targetProfiles = defaultProfiles();
  assert.equal(JSON.stringify(targetProfiles), JSON.stringify(sourceSnapshot.profiles));

  const targetStore = defaultStore() as unknown as Record<string, unknown>;
  assert.deepEqual(Object.keys(targetStore).sort(), sourceSnapshot.store_keys);
  assert.equal(targetStore.version, sourceSnapshot.version);
  assert.equal(targetStore.active_profile_id, sourceSnapshot.active_profile_id);
  assert.equal(JSON.stringify(targetStore.profiles), JSON.stringify(sourceSnapshot.profiles));
  assert.equal(typeof targetStore.updated_at, 'string');
  assert.match(String(targetStore.updated_at), /^\d{4}-\d\d-\d\dT.*Z$/);
  assert.equal(sourceSnapshot.updated_at_is_iso_string, true);
});

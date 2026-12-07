const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createSovereignSupabaseClient,
  getAuthStatus,
  getClient,
  getDatabaseStatus,
  getUserConfig,
  isConfigured,
  recordAuditEvent,
  setUserConfig,
} = require('../../../../backend/api/services/supabase_client.ts');

test('Supabase auth and database remain honestly unavailable in the source baseline', async () => {
  assert.equal(isConfigured(), false);
  assert.equal(getClient(), null);
  assert.equal(createSovereignSupabaseClient({}), null);
  assert.deepEqual(await getAuthStatus({}), {
    type: 'auth_status', ok: true, authenticated: false, configured: false, user: null,
  });
  assert.deepEqual(await getDatabaseStatus({}), {
    type: 'database_status', ok: false, configured: false, error: 'Database service not configured',
  });
  assert.deepEqual(await recordAuditEvent({ action: 'fixture' }), { ok: true, skipped: true });
});

test('user configuration reads through the supplied structural client', async () => {
  const calls: unknown[][] = [];
  const expected = [{ user_id: 'user-1', theme: 'dark' }];
  const client = { from(table: string) {
    calls.push(['from', table]);
    return {
      select(columns: string) {
        calls.push(['select', columns]);
        return { async eq(column: string, value: string) {
          calls.push(['eq', column, value]);
          return { data: expected, error: null };
        } };
      },
      async upsert() { return { error: null }; },
    };
  } };
  assert.equal(await getUserConfig(client, 'user-1'), expected);
  assert.deepEqual(calls, [['from', 'user_configs'], ['select', '*'], ['eq', 'user_id', 'user-1']]);
});

test('user configuration writes the keyed value through the supplied structural client', async () => {
  const calls: unknown[][] = [];
  const client = { from(table: string) {
    calls.push(['from', table]);
    return {
      select() { return { async eq() { return { data: null, error: null }; } }; },
      async upsert(value: Record<string, unknown>) {
        calls.push(['upsert', value]);
        return { error: null };
      },
    };
  } };
  assert.deepEqual(await setUserConfig(client, 'user-1', 'risk_thresholds', { max: 3 }), { ok: true });
  assert.deepEqual(calls, [['from', 'user_configs'], ['upsert', { user_id: 'user-1', risk_thresholds: { max: 3 } }]]);
});

test('configuration helpers preserve parameter and provider errors', async () => {
  await assert.rejects(getUserConfig(null, 'user-1'), { message: 'invalid_supabase_client_or_user_id' });
  await assert.rejects(setUserConfig(null, 'user-1', 'key', 1), { message: 'invalid_supabase_client_or_params' });
  const readFailure = { from() { return { select() { return { async eq() {
    return { data: null, error: { message: 'read denied' } };
  } }; }, upsert: async () => ({ error: null }) }; } };
  await assert.rejects(getUserConfig(readFailure, 'user-1'), { message: 'Unable to read user configuration: read denied' });
  const writeFailure = { from() { return { select() { return { async eq() { return { data: null, error: null }; } }; },
    async upsert() { return { error: { message: 'write denied' } }; } }; } };
  await assert.rejects(setUserConfig(writeFailure, 'user-1', 'key', 1), { message: 'Unable to write user configuration: write denied' });
});

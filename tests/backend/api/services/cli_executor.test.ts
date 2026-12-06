const assert = require('node:assert/strict');
const test = require('node:test');
const { backendDataSummary, backendStatus, backendStats, backendUniverse, botSell } = require('../../../../backend/api/services/cli_executor.ts');
const { BACKEND_CANDIDATES } = require('../../../../backend/services/runtime/paths.ts');

test('executor rejects explicit paths outside configured roots before subprocess execution', (t: any) => {
  const candidates = BACKEND_CANDIDATES.splice(0);
  t.after(() => BACKEND_CANDIDATES.push(...candidates));
  assert.deepEqual(backendStatus({ input: '../../etc/passwd' }), { ok: false, error: 'Path traversal denied: input outside allowed roots' });
  assert.deepEqual(backendStatus({ quality_report: '../../etc/passwd' }), { ok: false, error: 'Path traversal denied: quality_report outside allowed roots' });
  assert.deepEqual(backendDataSummary({ input: '../../etc/passwd' }), { ok: false, error: 'Path traversal denied: input outside allowed roots' });
  assert.deepEqual(backendUniverse({ input: '../../etc/passwd' }), { ok: false, error: 'Path traversal denied: input outside allowed roots' });
  assert.deepEqual(backendStats({ input: '../../etc/passwd' }), {
    available: false,
    ok: false,
    type: 'backend_stats',
    engine: 'sovereign_web_api',
    schema_version: 1,
    error: 'Path traversal denied: path outside repository root',
  });
});

test('bot sell validates required position ids without starting the bot process', () => {
  assert.deepEqual(botSell({}), { ok: false, error: 'position_id required' });
  assert.deepEqual(botSell({ position_id: '../unsafe' }), { ok: false, error: 'invalid_position_id' });
});

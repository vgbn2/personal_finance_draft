const test = require('node:test');
const assert = require('node:assert/strict');
const signalPromote = require('../../../../../backend/api/routes/market/signal_promote.ts');
const combinedPromote = require('../../../../../backend/api/routes/market/combined_promote.ts');
const combinedPaperCycle = require('../../../../../backend/api/routes/market/combined_paper_cycle.ts');

test('promotion routes retain paths, statuses, and reject non-POST requests before work', async () => {
  assert.equal(signalPromote.path, '/api/signal/promote');
  assert.equal(combinedPromote.path, '/api/combined-analysis/promote');
  assert.equal(combinedPaperCycle.path, '/api/combined-analysis/paper-cycle');
  assert.equal(signalPromote.status({ ok: false, error: 'auth_required' }), 401);
  assert.equal(signalPromote.status({ ok: false, error: 'Supabase not configured' }), 503);
  assert.equal(combinedPromote.status({ ok: false, error: 'auth_required' }), 401);
  assert.equal(combinedPaperCycle.status({ ok: false, error: 'auth_required' }), 401);
  const ctx = { req: { method: 'GET' } };
  assert.deepEqual(await signalPromote.handle({}, ctx), { ok: false, error: 'Method Not Allowed' });
  assert.deepEqual(await combinedPromote.handle({}, ctx), { ok: false, error: 'method_not_allowed' });
  assert.deepEqual(await combinedPaperCycle.handle({}, ctx), { ok: false, error: 'method_not_allowed' });
});

test('signal promotion rejects malformed IDs before querying signal or auth providers', async () => {
  const missing = await signalPromote.handle({ signalIds: [] }, { req: { method: 'POST' } });
  assert.deepEqual(missing, { ok: false, error: 'Missing or invalid signalIds' });
  const invalid = await signalPromote.handle({ signalIds: ['bad/id'] }, { req: { method: 'POST' } });
  assert.deepEqual(invalid, { ok: false, error: 'invalid_signal_ids', rejected_signal_ids: ['bad/id'] });
});

test('combined promotion and paper cycle require an authenticated principal before workflow work', async () => {
  assert.deepEqual(await combinedPromote.handle({}, { req: { method: 'POST' } }), { ok: false, error: 'auth_required' });
  assert.deepEqual(await combinedPaperCycle.handle({}, { req: { method: 'POST' } }), { ok: false, error: 'auth_required' });
});

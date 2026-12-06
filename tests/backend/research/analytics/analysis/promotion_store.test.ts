const test = require('node:test');
const os = require('node:os');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  appendWorkflowEvent,
  readWorkflow,
  scopePath,
  workflowScope,
} = require('../../../../../backend/research/analytics/analysis/promotion_store.ts');

test('combined workflow is immutable, idempotent, and isolated by stable principal scope', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'combined-workflow-'));
  try {
    const actor = { principal_id: 'analyst-service', identity_type: 'service', acting_user_id: 'user-123' };
    const first = appendWorkflowEvent({ root, scopeId: 'user-123', eventType: 'combined_signal_promoted', idempotencyKey: 'promotion-1', actor, payload: { asset_id: 'fx_pair:OTC:EURUSD', live_authorized: false }, now: '2026-07-11T12:00:00.000Z' });
    const duplicate = appendWorkflowEvent({ root, scopeId: 'user-123', eventType: 'combined_signal_promoted', idempotencyKey: 'promotion-1', actor, payload: { asset_id: 'fx_pair:OTC:EURUSD', live_authorized: false }, now: '2026-07-11T12:00:01.000Z' });
    assert.equal(first.ok, true);
    assert.ok(first.ok);
    assert.equal(first.duplicate, false);
    const paper = appendWorkflowEvent({ root, scopeId: 'user-123', eventType: 'combined_paper_operation', idempotencyKey: `paper:${first.event.event_id}`, actor, payload: { promotion_id: first.event.event_id, mode: 'paper', provider_submission: false }, now: '2026-07-11T12:01:00.000Z' });

    assert.ok(duplicate.ok);
    assert.equal(duplicate.duplicate, true);
    assert.ok(paper.ok);
    assert.equal(paper.event.sequence, 2);
    assert.equal(readWorkflow(root, 'user-123').events.length, 2);
    assert.equal(readWorkflow(root, 'user-456').events.length, 0);
    assert.equal(workflowScope({ authenticated: true, id: 'service', acting_user_id: 'user-123' }), 'user-123');

    const file = scopePath(root, 'user-123');
    const rows = fs.readFileSync(file, 'utf8').trim().split('\n');
    const tampered = JSON.parse(rows[0]!) as { payload: { live_authorized: boolean } };
    tampered.payload.live_authorized = true;
    fs.writeFileSync(file, `${JSON.stringify(tampered)}\n${rows[1]}\n`);
    const tamperedWorkflow = readWorkflow(root, 'user-123');
    assert.ok(!tamperedWorkflow.ok);
    assert.equal(tamperedWorkflow.error, 'workflow_checksum_mismatch');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('promotion store - cryptographic SHA-256 audit chain integrity', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promotion-audit-'));
  const scopeId = 'test_scope_1';
  try {
    const event1 = appendWorkflowEvent({ root, scopeId, eventType: 'signal_promoted', idempotencyKey: 'test_idempotency_1', actor: { principal_id: 'p1', identity_type: 'service', acting_user_id: 'u1' }, payload: { signal_ids: ['sig_1'], promoted_at: new Date().toISOString() } });
    assert.ok(event1.ok);
    assert.equal(event1.duplicate, false);
    assert.equal(event1.event.sequence, 1);
    assert.equal(event1.event.prior_checksum, '0'.repeat(64));
    assert.equal(typeof event1.event.checksum, 'string');
    assert.equal((event1.event.checksum as string).length, 64);
    const event2 = appendWorkflowEvent({ root, scopeId, eventType: 'signal_promoted', idempotencyKey: 'test_idempotency_2', actor: { principal_id: 'p1', identity_type: 'service', acting_user_id: 'u1' }, payload: { signal_ids: ['sig_2'], promoted_at: new Date().toISOString() } });
    assert.ok(event2.ok);
    assert.equal(event2.duplicate, false);
    assert.equal(event2.event.sequence, 2);
    assert.equal(event2.event.prior_checksum, event1.event.checksum);
    const dup = appendWorkflowEvent({ root, scopeId, eventType: 'signal_promoted', idempotencyKey: 'test_idempotency_1', actor: { principal_id: 'p1', identity_type: 'service', acting_user_id: 'u1' }, payload: { signal_ids: ['sig_1'] } });
    assert.ok(dup.ok);
    assert.equal(dup.duplicate, true);
    assert.equal(dup.event.event_id, event1.event.event_id);
    const readResult = readWorkflow(root, scopeId);
    assert.equal(readResult.ok, true);
    assert.equal(readResult.events.length, 2);
    assert.equal(readResult.last_checksum, event2.event.checksum);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const assert = require('node:assert/strict');
const test = require('node:test');
const { formatTableRow, summarizeStatus } = require('../../../../backend/api/services/data_formatter.ts');

test('formatTableRow returns original values without coercion', () => {
  const value = { count: 2 };
  assert.deepEqual(formatTableRow(12, value), { label: 12, value });
});

test('summarizeStatus preserves source truthiness and fallback semantics', () => {
  assert.deepEqual(summarizeStatus({ ok: 'yes', degraded: 1, type: 'ready' }), {
    ok: true,
    degraded: true,
    type: 'ready',
  });
  assert.deepEqual(summarizeStatus({ ok: false, degraded: false, type: '' }), {
    ok: false,
    degraded: false,
    type: 'unknown',
  });
  assert.deepEqual(summarizeStatus(null), { ok: false, degraded: false, type: 'unknown' });
});

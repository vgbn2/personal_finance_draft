import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTableRow, summarizeStatus } from '../../../../backend/api/services/data_formatter.ts';
import * as jobQueue from '../../../../backend/api/services/job_queue.ts';

test('web helpers format rows and queue jobs', () => {
  const row = formatTableRow('Symbol', 'BTCUSDT');
  assert.deepEqual(row, { label: 'Symbol', value: 'BTCUSDT' });

  const status = summarizeStatus({ ok: true, degraded: false, type: 'system_status' });
  assert.deepEqual(status, { ok: true, degraded: false, type: 'system_status' });

  jobQueue.clear();
  const job = jobQueue.enqueue({ id: 'job-1', kind: 'backtest' });
  assert.equal(jobQueue.list().length, 1);
  assert.equal(job.id, 'job-1');
  assert.ok(job.enqueued_at);
});

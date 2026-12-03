import assert from 'node:assert/strict';
import test from 'node:test';
import { backendStatus } from '../../../../backend/api/services/cli_executor.ts';

test('status cache distinguishes quality reports', () => {
  const input = '/tmp/opencode/status-cache-input.json';
  const first = { input, quality_report: '/tmp/opencode/status-cache-first.json' };
  const second = { input, quality_report: '/tmp/opencode/status-cache-second.json' };

  assert.notEqual(backendStatus(first).from_memory_cache, true);
  assert.notEqual(backendStatus(second).from_memory_cache, true);
  assert.equal(backendStatus(second).from_memory_cache, true);
});

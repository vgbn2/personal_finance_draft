const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { backendStatus } = require('../../../../backend/api/services/cli_executor.ts');

test('status cache distinguishes quality reports', () => {
  const input = path.join(os.tmpdir(), 'status-cache-input.json');
  const first = { input, quality_report: path.join(os.tmpdir(), 'status-cache-first.json') };
  const second = { input, quality_report: path.join(os.tmpdir(), 'status-cache-second.json') };

  assert.notEqual(backendStatus(first).from_memory_cache, true);
  assert.notEqual(backendStatus(second).from_memory_cache, true);
  assert.equal(backendStatus(second).from_memory_cache, true);
});

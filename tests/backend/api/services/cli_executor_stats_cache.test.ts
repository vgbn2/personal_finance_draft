import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { backendStats } from '../../../../backend/api/services/cli_executor.ts';

test('stats input cache does not bypass path validation', (t) => {
  const dir = fs.mkdtempSync(path.join('/tmp/opencode', 'stats-cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'report.json');
  fs.writeFileSync(input, '{}');

  assert.match(String(backendStats({ input }).error), /No equity curve found/);
  assert.match(String(backendStats({ input: '/etc/passwd' }).error), /Path traversal denied/);
});

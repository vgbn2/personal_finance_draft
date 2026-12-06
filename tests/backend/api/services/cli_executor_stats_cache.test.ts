const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { backendStats } = require('../../../../backend/api/services/cli_executor.ts');

test('stats input cache does not bypass path validation', (t: any) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-cache-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'report.json');
  fs.writeFileSync(input, '{}');

  assert.match(String(backendStats({ input }).error), /No equity curve found/);
  assert.match(String(backendStats({ input: '/etc/passwd' }).error), /Path traversal denied/);
});

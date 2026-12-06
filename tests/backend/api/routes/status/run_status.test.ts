const assert = require('node:assert/strict');
const os = require('node:os');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { after, test } = require('node:test');
const path = require('node:path');

const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'run-status-route-'));
process.env.SOVEREIGN_RUN_STATUS_PATH = path.join(tmpDir, 'run_status.json');
const route = require('../../../../../backend/api/routes/status/run_status.ts');

after(() => rmSync(tmpDir, { recursive: true, force: true }));

test('run status route exposes persisted loop status and preserves the source HTTP policy', () => {
  writeFileSync(process.env.SOVEREIGN_RUN_STATUS_PATH!, JSON.stringify({ example: { running: true } }));
  assert.equal(route.path, '/api/run/status');
  assert.equal(route.status({ ok: true }), 200);
  assert.equal(route.status({ ok: false }), 503);
  assert.equal(route.status(null), 503);
  assert.deepEqual(route.handle(), { ok: true, loops: { example: { running: true } } });
  assert.deepEqual(JSON.parse(readFileSync(process.env.SOVEREIGN_RUN_STATUS_PATH!, 'utf8')), { example: { running: true } });
});

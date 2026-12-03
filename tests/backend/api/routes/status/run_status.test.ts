import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { after, test } from 'node:test';
import path from 'node:path';

const tmpDir = mkdtempSync('/tmp/opencode/run-status-route-');
process.env.SOVEREIGN_RUN_STATUS_PATH = path.join(tmpDir, 'run_status.json');
const { default: route } = await import('../../../../../backend/api/routes/status/run_status.ts');

after(() => rmSync(tmpDir, { recursive: true, force: true }));

test('run status route exposes persisted loop status and preserves the source HTTP policy', () => {
  writeFileSync(process.env.SOVEREIGN_RUN_STATUS_PATH!, JSON.stringify({ example: { running: true } }));
  assert.equal(route.path, '/api/run/status');
  assert.equal(route.status({ ok: true }), 200);
  assert.equal(route.status({ ok: false }), 503);
  assert.equal(route.status(null), null);
  assert.deepEqual(route.handle(), { ok: true, loops: { example: { running: true } } });
  assert.deepEqual(JSON.parse(readFileSync(process.env.SOVEREIGN_RUN_STATUS_PATH!, 'utf8')), { example: { running: true } });
});

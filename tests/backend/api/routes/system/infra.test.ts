const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const route = require('../../../../../backend/api/routes/system/infra.ts');
const { dockerLogs } = require('../../../../../backend/api/services/infra_service.ts');

test('infra validates container names before spawning and preserves status contracts', () => {
  for (const container of [undefined, '', '../escape', 'name;whoami', {}, 'a/b']) {
    assert.deepEqual(dockerLogs(container), { error: 'invalid container name' });
    assert.deepEqual(route.handle({ resource: 'logs', container }), { ok: false, error: 'invalid container name' });
  }
  assert.deepEqual(route.handle({ resource: 'unknown' }), { error: 'unknown resource: unknown' });
  assert.equal(route.status({ error: 'docker_unavailable' }), 200);
  assert.equal(route.status({ error: 'permission denied' }), 500);
  assert.equal(route.status(null), 200);
});

test('infra actual subprocess calls fail closed under denied child-process permissions', () => {
  const service = pathToFileURL(path.resolve(__dirname, '../../../../../backend/api/services/infra_service.ts')).href;
  const root = path.resolve(__dirname, '../../../../../');
  const result = spawnSync(process.execPath, [
    '--permission', `--allow-fs-read=${root}`, '--input-type=module', '--eval',
    `import assert from 'node:assert/strict';
     const {dockerImages,dockerPs,dockerLogs}=await import(${JSON.stringify(service)});
     assert.equal(typeof dockerImages().error,'string');
     assert.deepEqual(dockerPs(),[]);
     assert.equal(typeof dockerLogs('safe-container',5001).error,'string');`,
  ], { env: {}, encoding: 'utf8', timeout: 10_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});

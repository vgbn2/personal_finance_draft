const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DOCKER_COMPOSE = path.join(REPO_ROOT, 'docker-compose.yml');
const ENV_MANIFEST = path.join(REPO_ROOT, 'configs', 'system', 'environment_manifest.json');
const CONTAINER_RUNBOOK = path.join(REPO_ROOT, 'docs', 'runbooks', 'container-runtime.md');

function read(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

test('deployment manifests and docs agree on the active web bridge contract', () => {
  const compose = read(DOCKER_COMPOSE);
  const manifest = JSON.parse(read(ENV_MANIFEST));
  const docs = read(CONTAINER_RUNBOOK);

  assert.match(compose, /SOVEREIGN_WEB_PORT:\s*8787/);
  assert.match(compose, /SOVEREIGN_CACHE_TTL_MS:\s*30000/);
  assert.match(compose, /SOVEREIGN_CACHE_MAX_ENTRIES:\s*100/);

  const webService = manifest.compose_services.web;
  assert.ok(webService, 'environment_manifest.json must declare a web compose service');
  assert.equal(webService.fixed_overrides.SOVEREIGN_WEB_PORT, '8787');
  assert.equal(webService.fixed_overrides.SOVEREIGN_CACHE_TTL_MS, '30000');
  assert.equal(webService.fixed_overrides.SOVEREIGN_CACHE_MAX_ENTRIES, '100');

  assert.match(docs, /sv-web/);
  assert.match(docs, /8787/);
  assert.match(docs, /SOVEREIGN_ALLOW_LOCAL_GUEST=false/);

  console.log(JSON.stringify({
    type: 'deployment_manifest_contract',
    compose_port: 8787,
    cache_ttl_ms: 30000,
    manifest_web_service: true,
    docs_aligned: true,
  }, null, 2));
});

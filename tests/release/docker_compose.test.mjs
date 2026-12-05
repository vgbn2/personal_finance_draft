import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Dockerfile and docker-compose.yml match refactor entrypoints and fail-closed defaults', () => {
  const dockerfile = readFileSync(resolve(root, 'Dockerfile'), 'utf8');
  const compose = readFileSync(resolve(root, 'docker-compose.yml'), 'utf8');

  assert.doesNotMatch(dockerfile + compose, /frontend\/cli-tui|backend\/mcp_server|tools\/agent\/|tools\/data_ops\//);
  assert.match(dockerfile, /FROM golang:1\.24-alpine AS go-builder/);
  assert.match(dockerfile, /FROM node:24\.19\.0-bookworm-slim AS runtime/);
  assert.match(dockerfile, /CMD \["node", "backend\/api\/app\.ts"\]/);
  assert.match(dockerfile, /COPY backend\/data \.\/backend\/data/);
  assert.match(dockerfile, /COPY backend\/services \.\/backend\/services/);
  assert.match(dockerfile, /COPY --from=build --chown=node:node \/app\/backend\/data \.\/backend\/data/);
  assert.match(dockerfile, /COPY --from=build --chown=node:node \/app\/backend\/services \.\/backend\/services/);

  for (const rel of [
    'backend/go/go.mod',
    'backend/api/app.ts',
    'frontend/cli/sovereign_cli.ts',
    'backend/scripts/ops/host_health.ts',
    'backend/scripts/ops/host_backup.ts',
    'backend/scripts/ops/quant_research_harness.ts',
  ]) {
    assert.equal(existsSync(resolve(root, rel)), true, `Missing referenced path: ${rel}`);
  }

  for (const service of ['web:', 'paper-bot:', 'alpaca-paper-bot:', 'feedd:', 'backfill:', 'portfolio-monitor:', 'host-health:', 'host-backup:', 'quant:', 'searxng:']) {
    assert.ok(compose.includes(service), `Missing compose service: ${service}`);
  }
  assert.match(compose, /SOVEREIGN_DEPLOYMENT_PROFILE: \$\{SOVEREIGN_DEPLOYMENT_PROFILE:-all-in-one\}/);
  assert.match(compose, /SOVEREIGN_FEEDD_SOCKET: \/var\/run\/sovereign\/feedd\.sock/);
  assert.match(compose, /\$\{SOVEREIGN_SEARXNG_BIND:-127\.0\.0\.1\}:8888:8080/);
  assert.match(compose, /searxng\/searxng@sha256:6d4c6fa77ff704d35d4123613986a14ef1555e9e8a64b11c0a44d8c0b94988f7/);
  assert.doesNotMatch(compose, /quant_research_harness\.ts[^\n]*\|\|\s*true/);
  assert.match(compose, /"sh", "-ec", "while true; do node backend\/scripts\/ops\/quant_research_harness\.ts --once;/);
  assert.match(compose, /\$\{SOVEREIGN_WEB_BIND:-127\.0\.0\.1\}:8787:8787/);
  assert.match(compose, /LIVE_TRADING: "false"/);
  assert.match(compose, /SOVEREIGN_EXECUTION_AUTHORIZED: "false"/);
});

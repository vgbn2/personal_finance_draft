import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Dockerfile and docker-compose.yml match v2 entrypoints, clean image tags, and fail-closed defaults', () => {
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
  assert.match(compose, /node backend\/scripts\/ops\/quant_research_harness\.ts "\$\$@"/);
  assert.match(compose, /\$\{SOVEREIGN_WEB_BIND:-127\.0\.0\.1\}:8787:8787/);
  assert.match(compose, /LIVE_TRADING: "false"/);
  assert.match(compose, /SOVEREIGN_EXECUTION_AUTHORIZED: "false"/);

  // What: Env-var driven Compose service flags, memory ceilings, and strategy mount checks.
  // Does: Verifies Compose honors runtime env vars across all services, retains 2560M/1536M V8 ceilings on backfill/quant, and mounts curated/automated strategies.
  // Why: Ensures container behavior matches live host configuration via .env.services/*.env rather than hardcoded CLI flags.
  for (const envVar of [
    'ALPACA_PAPER_INTERVAL_MIN',
    'ALPACA_PAPER_MIN_TRUST_SCORE',
    'ALPACA_PAPER_MAX_NOTIONAL',
    'ALPACA_PAPER_DAILY_MAX_NOTIONAL',
    'ALPACA_PAPER_ALLOWED_TIMEFRAMES',
    'BACKFILL_INTERVAL_SECS',
    'BACKFILL_DEEP_ALL',
    'HOST_HEALTH_INTERVAL_SECS',
    'HOST_HEALTH_TS_MAX_AGE_MIN',
    'HOST_HEALTH_MIN_FREE_GB',
    'HOST_HEALTH_MIN_FREE_PERCENT',
    'HOST_BACKUP_EXTERNAL_DIR',
    'HOST_BACKUP_ROOT',
    'HOST_BACKUP_INTERVAL_SECS',
    'HOST_BACKUP_RETENTION_DAYS',
    'HOST_BACKUP_MAX_COUNT',
    'QUANT_ALL_MARKETS',
    'QUANT_UNIVERSE',
    'QUANT_FROM',
    'QUANT_TO',
  ]) {
    assert.ok(compose.includes(envVar), `Missing Compose env var interpolation: ${envVar}`);
  }
  assert.match(compose, /NODE_OPTIONS: --max-old-space-size=2560/);
  assert.match(compose, /NODE_OPTIONS: --max-old-space-size=1536/);

  // What: Per-service env_file isolation and strategy persistence checks.
  // Does: Verifies each service loads .env followed by its dedicated .env.services/*.env override and mounts curated/automated strategies.
  // Why: Prevents regressions that would re-centralize secrets into .env or lose host-owned strategies on container rebuild.
  for (const envEntry of [
    '${SOVEREIGN_WEB_ENV_FILE:-.env.services/web.env}',
    '${SOVEREIGN_BOT_ENV_FILE:-.env.services/bot.env}',
    '${SOVEREIGN_BOT_ALPACA_PAPER_ENV_FILE:-.env.services/bot-alpaca-paper.env}',
    '${SOVEREIGN_BACKFILL_ENV_FILE:-.env.services/backfill.env}',
    '${SOVEREIGN_PORTFOLIO_MONITOR_ENV_FILE:-.env.services/portfolio-monitor.env}',
    '${SOVEREIGN_HOST_HEALTH_ENV_FILE:-.env.services/host-health.env}',
    '${SOVEREIGN_HOST_BACKUP_ENV_FILE:-.env.services/host-backup.env}',
    '${SOVEREIGN_QUANT_ENV_FILE:-.env.services/quant.env}',
  ]) {
    assert.ok(compose.includes(envEntry), `Missing per-service env_file entry: ${envEntry}`);
  }
  assert.ok(
    compose.includes('./configs/strategies/automated:/app/configs/strategies/automated'),
    'Missing quant bind mount: ./configs/strategies/automated:/app/configs/strategies/automated',
  );
  assert.ok(
    compose.includes('./configs/strategies/curated:/app/configs/strategies/curated:ro'),
    'Missing curated strategy bind mount: ./configs/strategies/curated:/app/configs/strategies/curated:ro',
  );

  // What: Resource memory limits, quant router wiring, host-backup container root, and searxng parity checks.
  // Does: Asserts per-service deploy.resources.limits.memory, SOVEREIGN_ROUTER_* on quant, HOST_BACKUP_ROOT=/data/backups, and SEARXNG_ENV_FILE + external volume parity.
  // Why: Prevents regressions of LIVE-01..LIVE-05 container parity invariants.
  assert.match(dockerfile, /configs\/strategies\/automated configs\/strategies\/curated/);
  for (const memLimit of ['memory: 256M', 'memory: 512M', 'memory: 1024M', 'memory: 1536M', 'memory: 2048M', 'memory: 3072M']) {
    assert.ok(compose.includes(memLimit), `Missing Compose memory limit: ${memLimit}`);
  }
  for (const routerKey of [
    'SOVEREIGN_ROUTER_URL:',
    'SOVEREIGN_ROUTER_URLS:',
    'SOVEREIGN_ROUTER_KEY:',
    'SOVEREIGN_ROUTER_MODEL:',
    'SOVEREIGN_ROUTER_FALLBACK_MODELS:',
    'SOVEREIGN_ROUTER_TIMEOUT_MS:',
  ]) {
    assert.ok(compose.includes(routerKey), `Missing quant router pass-through env: ${routerKey}`);
  }
  assert.match(compose, /HOST_BACKUP_ROOT:\s*\/data\/backups/);
  assert.match(compose, /\$\{SEARXNG_ENV_FILE:-\$\{SOVEREIGN_SEARXNG_ENV_FILE:-\.env\.services\/searxng\.env\}\}/);
  assert.match(compose, /external:\s*\$\{SEARXNG_EXTERNAL_VOLUMES:-false\}/);

  // What: Opt-in Tailscale sidecar profile, userspace default, state volume, and fail-closed safety checks.
  // Does: Verifies the tailscale service stays behind profiles: [tailscale], defaults TS_USERSPACE to true, mounts/declares tailscale_state, omits funnel flags, and preserves LIVE_TRADING: "false".
  // Why: Keeps Issue #137 tailnet access strictly opt-in and unprivileged-LXC compatible without exposing public endpoints or altering paper-only defaults.
  const tailscaleMatch = compose.match(/\n  tailscale:\n([\s\S]*?)\nnetworks:/);
  assert.ok(tailscaleMatch, 'Missing Compose tailscale service block');
  const tailscaleBlock = tailscaleMatch[1];
  assert.match(tailscaleBlock, /container_name:\s*sv-tailscale/);
  assert.match(tailscaleBlock, /profiles:\s*\[tailscale\]/);
  assert.match(tailscaleBlock, /image:\s*\$\{SOVEREIGN_TAILSCALE_IMAGE:-tailscale\/tailscale:stable@sha256:[a-f0-9]{64}\}/);
  assert.match(tailscaleBlock, /restart:\s*unless-stopped/);
  assert.match(tailscaleBlock, /depends_on:\s*\[web\]/);
  assert.match(tailscaleBlock, /TS_AUTHKEY:\s*\$\{TS_AUTHKEY:-\}/);
  assert.match(tailscaleBlock, /TS_HOSTNAME:\s*\$\{TS_HOSTNAME:-sovereign-web\}/);
  assert.match(tailscaleBlock, /TS_STATE_DIR:\s*\/var\/lib\/tailscale/);
  assert.match(tailscaleBlock, /TS_USERSPACE:\s*\$\{TS_USERSPACE:-true\}/);
  assert.match(tailscaleBlock, /TS_EXTRA_ARGS:\s*\$\{TS_EXTRA_ARGS:-\}/);
  assert.match(tailscaleBlock, /TS_SERVE_CONFIG:\s*\$\{TS_SERVE_CONFIG:-\}/);
  assert.match(tailscaleBlock, /tailscale_state:\/var\/lib\/tailscale/);
  assert.match(tailscaleBlock, /memory:\s*128M/);
  assert.doesNotMatch(tailscaleBlock, /--funnel|\bfunnel\b/i);
  assert.match(compose, /\nvolumes:\n[\s\S]*?\n  tailscale_state:/);
  assert.match(compose, /LIVE_TRADING:\s*"false"/);
  assert.match(compose, /SOVEREIGN_EXECUTION_AUTHORIZED:\s*"false"/);

  // What: Canonical default Docker image tag contract.
  // Does: Asserts Compose defaults use sovereign-trades:runtime and sovereign-trades:feedd and rejects any "refactor" tag in image lines.
  // Why: Prevents temporary branch names from leaking into production container tags on CT 100/CT 114.
  assert.match(compose, /image:\s*\$\{SOVEREIGN_IMAGE_REF:-sovereign-trades:runtime\}/);
  assert.match(compose, /image:\s*\$\{SOVEREIGN_FEEDD_IMAGE_REF:-sovereign-trades:feedd\}/);
  assert.doesNotMatch(compose, /image:[^\n]*refactor/i);
});

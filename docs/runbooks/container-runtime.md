# Container Runtime Runbook

## Overview

The container runtime packages the Node.js 24 TypeScript control plane (`backend/api/app.ts`, `frontend/cli/sovereign_cli.ts`), the compiled React dashboard (`build/dashboard`), and the C++20 native engine (`build/core/sovereign_wealth`, linked against `libgomp.so.1`) into a non-root (`node`, UID 1000) Debian Bookworm Slim OCI image (`Dockerfile`, `target: runtime`). A separate Alpine image (`target: feedd-runtime`) packages the Go market feed daemon (`sovereign-feedd`).

## Compose Services & Profiles (`docker-compose.yml`)

All services default to `LIVE_TRADING="false"` and `SOVEREIGN_EXECUTION_AUTHORIZED="false"`.

| Profile | Service(s) | Container(s) | Purpose |
|---|---|---|---|
| *(default)* | `web` | `sv-web` | HTTP/WebSocket API on `${SOVEREIGN_WEB_BIND:-127.0.0.1}:8787` (`SOVEREIGN_ALLOW_LOCAL_GUEST=false` by default) |
| `paper` | `paper-bot` | `sv-paper-bot` | Simulated paper trading bot (`sovereign_cli.ts run bot paper`) |
| `paper-alpaca` | `alpaca-paper-bot`, `feedd` | `sv-bot-alpaca-paper`, `sv-feedd` | Alpaca paper bot + Go feed daemon via `feedd-sock` (`/var/run/sovereign/feedd.sock`) |
| `writer` | `backfill` | `sv-backfill` | Market data backfill daemon (`backfill-daemon --interval-secs 1800`) |
| `monitoring` | `portfolio-monitor`, `host-health`, `host-backup` | `sv-portfolio-monitor`, `sv-host-health`, `sv-host-backup` | Portfolio monitoring, host disk/TS health checks, and scheduled backups |
| `quant` | `quant` | `sv-quant` | Periodic quant research harness (`backend/scripts/ops/quant_research_harness.ts --once`) |

### Per-Service Environment Isolation & Persistent Mounts

- **Layered `env_file` configuration:** Each Sovereign Compose service (`web`, `paper-bot`, `alpaca-paper-bot`, `backfill`, `portfolio-monitor`, `host-health`, `host-backup`, `quant`) loads `.env` (`required: false`) first and its dedicated `.env.services/<name>.env` (`required: false`) second, so service-specific keys override central defaults without requiring `.env.services/` in local dev.
- **CT 114 scrubbed central env & live-secret guard:** On CT 114, `operator_promote.sh` resolves `CT114_ENV_FILE` (defaulting to `$CT114_STATE_DIR/.env.central`, falling back to `.env`), symlinks `.env.services/`, and runs a fail-closed live-secret guard across both the central env file and `.env.services/*.env` before linking `.env` or stopping the active stack.
- **Backup destination (`host-backup`):** `host-backup` mounts `${SOVEREIGN_BACKUP_DIR:-./storage/backups}:/data/backups` and writes scheduled backups to `/data/backups` (set `SOVEREIGN_BACKUP_DIR=/data/backups` or the host backup directory in `.env.services/host-backup.env` / `.env.central`).
- **Automated quant strategies (`quant`):** `quant` bind-mounts `./configs/strategies/automated:/app/configs/strategies/automated` (symlinked from `$CT114_STATE_DIR/configs/strategies/automated` during immutable releases) so strategy YAMLs written by `quant_research_harness.ts` persist across container rebuilds and release swaps.

---

## 1. Inspection (Read-Only)

```bash
# Verify Docker daemon and Compose config
docker version
docker compose config --profiles

# Inspect built runtime image user and size
docker image inspect sovereign-trades:refactor --format 'Id: {{.Id}} | User: {{.Config.User}} | Size: {{.Size}} bytes'

# Verify native binary shared library resolution inside the runtime image
docker run --rm --entrypoint ldd sovereign-trades:refactor /app/build/core/sovereign_wealth
```

*Healthy signature:* `User: node`, all shared libraries (including `libgomp.so.1`) resolved.

---

## 2. Build & Start

```bash
# Build runtime image
npm run docker:build

# Start default web service (127.0.0.1:8787)
npm run docker:up

# Or start with a specific Compose profile (e.g., paper, writer, monitoring, quant)
docker compose --profile monitoring up -d
```

---

## 3. Verification

```bash
# 1. Non-root execution check (expect UID 1000)
docker run --rm --network none --read-only --tmpfs /tmp --entrypoint id sovereign-trades:refactor -u

# 2. Native core binary check
docker run --rm --network none --read-only --tmpfs /tmp --entrypoint /app/build/core/sovereign_wealth sovereign-trades:refactor --help

# 3. Compose contract tests
npm run test:deploy

# 4. Live web healthcheck (when web service is running)
curl -fsS http://127.0.0.1:8787/health
```

---

## 4. Rollback & Cleanup

```bash
# Stop all Compose services across profiles
docker compose --profile paper --profile paper-alpaca --profile writer --profile monitoring --profile quant down

# Remove local image tag if needed
docker rmi sovereign-trades:refactor
```

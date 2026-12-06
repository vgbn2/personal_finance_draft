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
- **CT 114 scrubbed central env & live-secret guard:** On CT 114, `operator_promote.sh` resolves `CT114_ENV_FILE` (defaulting to `$CT114_STATE_DIR/.env.central`, falling back to `.env`), symlinks `.env.services/`, and runs a fail-closed live-secret guard driven by `configs/system/environment_manifest.json` (`execution`-class keys) across both the central env file and `.env.services/*.env` before linking `.env` or stopping the active stack.
- **Env-driven runtime parameters & V8 memory ceilings:** Services honor `.env` / `.env.services/*.env` overrides instead of hardcoded CLI flags:
  - `alpaca-paper-bot`: `ALPACA_PAPER_INTERVAL_MIN` (5), `ALPACA_PAPER_MIN_TRUST_SCORE` (50), `ALPACA_PAPER_MAX_NOTIONAL` (100), `ALPACA_PAPER_DAILY_MAX_NOTIONAL` (2500), `ALPACA_PAPER_ALLOWED_TIMEFRAMES` (`1m,5m,15m,1h,1d`).
  - `backfill`: `NODE_OPTIONS=--max-old-space-size=2560`, `BACKFILL_INTERVAL_SECS` (1800), `BACKFILL_DEEP_ALL` (`false`).
  - `portfolio-monitor`: `PORTFOLIO_MONITOR_SCOPE`, `PORTFOLIO_MONITOR_ALPACA_SCOPE`, `PORTFOLIO_MONITOR_INTERVAL_SECS`, `PORTFOLIO_MONITOR_TIMEOUT_MS` (read natively by `portfolio-monitor --json`).
  - `host-health`: `HOST_HEALTH_INTERVAL_SECS` (300), `HOST_HEALTH_TS_MAX_AGE_MIN` (120), `HOST_HEALTH_MIN_FREE_GB` (10), `HOST_HEALTH_MIN_FREE_PERCENT` (10).
  - `host-backup`: `HOST_BACKUP_EXTERNAL_DIR` (fallback `SOVEREIGN_BACKUP_DIR`, `./storage/backups`) mounted at `/data/backups`, `HOST_BACKUP_ROOT` (`/data/backups`), `HOST_BACKUP_INTERVAL_SECS` (86400), `HOST_BACKUP_RETENTION_DAYS` (30), `HOST_BACKUP_MAX_COUNT` (14).
  - `quant`: `NODE_OPTIONS=--max-old-space-size=1536`, `QUANT_INTERVAL_SECS` (60), `QUANT_ALL_MARKETS`, `QUANT_UNIVERSE`, `QUANT_FROM`, `QUANT_TO`, plus `SOVEREIGN_ROUTER_*` from `quant.env` / `.env`.
- **Host-owned strategy mounts:** `web` and `alpaca-paper-bot` mount `./configs/strategies/curated` and `./configs/strategies/automated` read-only (`:ro`), and `quant` mounts `./configs/strategies/automated` read-write so host-maintained and automated strategy YAMLs persist across container rebuilds and release swaps without being tracked in git.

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

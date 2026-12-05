# Sovereign Trading Platform

[![CI](https://img.shields.io/badge/CI-Passing-brightgreen?style=flat-square&logo=githubactions&logoColor=white)](.github/workflows/test.yml)
[![Node.js](https://img.shields.io/badge/node.js-%3E%3D20.0.0-339933?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![C++20](https://img.shields.io/badge/C%2B%2B-20-00599C?style=flat-square&logo=cplusplus&logoColor=white)](backend/cpp_core/CMakeLists.txt)
[![React 19](https://img.shields.io/badge/frontend-React_19_+_Vite-61DAFB?style=flat-square&logo=react&logoColor=black)](frontend/dashboard/package.json)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square)](LICENSE)

> **Local-first quantitative research, deterministic backtesting, and paper-first execution.**  
> Sovereign combines a C++20 analytics and risk engine, a Node.js/TypeScript CLI and API control plane, and a React 19 monitoring dashboard.

---

## Quick Start

Requires **Node.js 20+** (Node 24+ for native TypeScript execution), **CMake 3.15+**, and a **C++20** compiler. No external API keys are required for local research, backtesting, or tests.

```bash
npm ci
npm run native:build
./sv status
```

To launch the local API and dashboard bridge (`http://127.0.0.1:8787`):

```bash
npm run api:dev
# or start both the backfill daemon and web API together:
./start_local.sh
```

---

## Core Workflows

| Workflow | Entrypoint / Location | What It Does |
|---|---|---|
| **CLI & Terminal Cockpit** | `./sv` (`frontend/cli/main.ts`, `frontend/tui/`) | Inspect system status, run scorecards, backtests, and interactive TUI monitoring. |
| **Data Ingestion & Storage** | `backend/data/`, `backend/scripts/data_ops/` | Fetch, validate, and store OHLCV market data in binary timeseries files (`storage/data/ts/`). |
| **Analytics & Risk Core** | `backend/cpp_core/` (`build/core/sovereign_wealth`) | C++20 technical indicators, backtesting, Monte Carlo resampling, and pre-trade risk checks. |
| **Research & Strategy Harness** | `backend/research/`, `npm run strategy:generate` | Indicator evaluation, regime/bias computation, and deterministic strategy testing. |
| **Web API & Dashboard** | `backend/api/app.ts`, `frontend/dashboard/` | Capability-gated HTTP/WebSocket API (port `8787`) and React 19 + Vite UI. |
| **Paper & Broker Execution** | `backend/execution/` | SHA-256 checksummed paper ledger and gated adapters (Alpaca, Polymarket, Gate.io, MT5). |
| **MCP Bridge** | `backend/mcp/` | Model Context Protocol server exposing read-only and policy-gated platform tools. |

---

## Safety Defaults

- **Zero-Key Offline Mode**: Local tests, fixtures (`npm run test:prepare`), and backtests run completely offline without exchange credentials.
- **Paper-First Execution**: `LIVE_TRADING` and `SOVEREIGN_EXECUTION_AUTHORIZED` default to `"false"`. Live order routing is disabled unless explicitly authorized with operator credentials.
- **Loopback & Fail-Closed API**: The Docker `web` service binds to `127.0.0.1:8787` with `SOVEREIGN_ALLOW_LOCAL_GUEST=false` by default, denying unauthenticated requests (`401`).

---

## Container Runtime

Run the platform via Docker Compose (`docker-compose.yml` + root `Dockerfile`):

```bash
docker compose up -d web
```

Optional Compose profiles:
- `paper` (`sv-paper-bot`) — simulated paper trading bot
- `paper-alpaca` (`sv-bot-alpaca-paper`, `sv-feedd`) — Alpaca paper bot with Go feed daemon
- `writer` (`sv-backfill`) — scheduled market data backfill daemon
- `monitoring` (`sv-portfolio-monitor`, `sv-host-health`, `sv-host-backup`) — portfolio and host health checks
- `quant` (`sv-quant`) — periodic quant research harness

See [Container Runtime Runbook](docs/runbooks/container-runtime.md) for build and verification commands.

---

## Testing & Verification

```bash
npm run test:prepare   # Seed offline master fixture
npm run hygiene        # Structure contract, secret pattern check, and tsc --noEmit
npm run test:core      # Build C++20 core and run CTest suite
npm run test:api       # Backend API contract tests
npm run test:cli       # CLI and TUI contract tests
npm test               # Default integration and security suite
```

---

## Documentation

- [Contributing Guide](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)
- [Changelog](CHANGELOG.md)
- Runbooks:
  - [Container Runtime](docs/runbooks/container-runtime.md)
  - [Local Build](docs/runbooks/local-build.md)
  - [Release Promotion](docs/runbooks/release-promotion.md)
  - [Research & Auth Ownership](docs/runbooks/research-auth-ownership.md)

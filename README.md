# Sovereign Trading Platform

[![CI](https://img.shields.io/badge/CI-Passing-brightgreen?style=flat-square&logo=githubactions&logoColor=white)](.github/workflows/test.yml)
[![Node.js](https://img.shields.io/badge/node.js-%3E%3D20.0.0-339933?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![C++20](https://img.shields.io/badge/C%2B%2B-20-00599C?style=flat-square&logo=cplusplus&logoColor=white)](backend/cpp_core/CMakeLists.txt)
[![React 19](https://img.shields.io/badge/frontend-React_19_+_Vite-61DAFB?style=flat-square&logo=react&logoColor=black)](frontend/dashboard/package.json)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square)](LICENSE)

> **Local-first quantitative research, deterministic backtesting, and paper-first execution.**  
> Sovereign combines a C++20 analytics and risk engine, a Node.js/TypeScript CLI and API control plane, and a React 19 monitoring dashboard.

---

## 1. Prerequisites & Downloading Packages

### System Requirements
- **Required**: **Node.js 24+** (native TypeScript execution; `>=20.0.0` in `package.json`), **npm 10+**, **CMake 3.15+**, a **C++20** compiler (`g++` / `clang++`), and **SQLite 3** development headers (`libsqlite3-dev`).
- **Optional**: **Go 1.24+** (native `sovereign-feedd` market feed daemon) and **Docker Engine + Docker Compose v2** (containerized runtime).

Install OS build dependencies:

```bash
# Debian / Ubuntu
sudo apt-get update && sudo apt-get install -y git build-essential cmake libsqlite3-dev

# macOS (Homebrew)
brew install git cmake sqlite node
```

### Clone & Install Packages
Root `npm ci` automatically installs dependencies for all npm workspaces (`backend/api`, `backend/execution`, `backend/mcp`, and `frontend/dashboard`):

```bash
git clone https://github.com/vgbn2/personal_finance_draft.git
cd personal_finance_draft
npm ci --ignore-scripts
npm run native:doctor
```

---

## 2. Building

| Target | Command | Output |
|---|---|---|
| **C++20 Analytics & Risk Core** | `npm run native:build` | `build/core/sovereign_wealth` |
| **React 19 Web Dashboard** | `npm run build` | `build/dashboard/` |
| **Go Market Feed Daemon** *(optional)* | `cd backend/go && go build -o ../../build/sovereign-feedd ./cmd/sovereign-feedd` | `build/sovereign-feedd` |
| **Docker Images** *(optional)* | `docker compose build web feedd` | `sovereign-trades:refactor` + `sovereign-trades:feedd-refactor` |

---

## 3. Private Credentials & Configuration

> **Zero-Key Offline Default:** Local tests, recorded fixtures (`npm run test:prepare`), backtests, and the SHA-256 checksummed paper ledger run offline without an `.env` file or exchange API keys.

Create a private local `.env` file (never commit `.env` to git) or run the interactive setup wizard (`./sv setup`):

```bash
cp .env.example .env
chmod 600 .env
```

Key variable groups in [`.env.example`](.env.example):

| Group | Variables | Notes |
|---|---|---|
| **API & Dashboard Auth** | `SOVEREIGN_API_TOKEN`, `SOVEREIGN_CLIENT_TOKEN`, `SOVEREIGN_MCP_SERVICE_TOKEN`, `SOVEREIGN_WEB_BIND`, `SOVEREIGN_ALLOW_LOCAL_GUEST` | Web API binds to `127.0.0.1:8787` by default. Docker sets `SOVEREIGN_ALLOW_LOCAL_GUEST=false` (`401` without auth). Keep `SOVEREIGN_MCP_SERVICE_TOKEN` in the MCP process only, never in browser bundles. |
| **Market Data Providers** *(optional)* | `FRED_API_KEY`, `FINNHUB_API_KEY`, `TWELVE_DATA_API_KEY`, `KALSHI_API_KEY`, `OPENSKY_*`, `TRUFLATION_API_KEY`, `GLASSNODE_API_KEY`, `PMXT_API_KEY` | Needed only for optional external feeds; Yahoo/Binance public data works without keys. |
| **Paper vs. Live Brokers** | `ALPACA_PAPER_API_KEY`, `ALPACA_PAPER_SECRET_KEY` *(paper)*; `ALPACA_LIVE_*`, `GATEIO_*`, `POLYMARKET_PRIVATE_KEY`, `POLYMARKET_API_*`, `POLYMARKET_FUNDER_ADDRESS`, `MT5_*` *(live)* | Leave live credentials empty on research/staging hosts. |
| **Safety & Risk Gates** | `LIVE_TRADING=false`, `SOVEREIGN_EXECUTION_AUTHORIZED=false`, `SOVEREIGN_TRADE_PIN`, `CURRENT_PORTFOLIO_DRAWDOWN`, `MAX_ALLOWED_DRAWDOWN` | Fail-closed defaults keep all live order routing disabled unless explicitly authorized. |
| **Optional Integrations** | `SOVEREIGN_SUPABASE_URL`, `SOVEREIGN_SUPABASE_PUBLISHABLE_KEY`, `SOVEREIGN_SUPABASE_SECRET_KEY`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | Optional Supabase sync and local Ollama inference (`http://localhost:11434`). |

**Least-Privilege Warning:** Never place real-money keys (`ALPACA_LIVE_*`, `POLYMARKET_PRIVATE_KEY`, `GATEIO_*`, `MT5_PASSWORD`) into shared research or paper-bot container `.env` files. For multi-service hosts, use `npm run host:prepare-central-env` and see [Research & Auth Ownership](docs/runbooks/research-auth-ownership.md).

---

## 4. User Manual

### CLI (`./sv`) & Terminal Cockpit (TUI)
`./sv` launches the TypeScript CLI directly via Node 24 (`--json` outputs machine-readable JSON):

```bash
./sv status                                  # System phase, cache, and data-quality status
./sv doctor                                  # Inspect local runtime, native core, and broker readiness
./sv backend                                 # Inspect C++20 backend runtime, stats, and integrity
./sv demo                                    # Run end-to-end deterministic research demo
./sv backfill --timeframe 1d --days 365      # Build historical OHLCV cache
./sv bt --timeframe 1d --fee-bps 2 --slippage-bps 3   # Run backtest against cached data
./sv optimize --allow-degraded --train-ratio 0.7      # Sweep indicator periods
./sv strategy new                            # Create a validated strategy plan
./sv strategy sync                           # Refresh strategy registry from configs/strategies
./sv portfolio-monitor                       # Read-only portfolio/risk monitor loop
./sv market monitor                          # Read-only latest-price/freshness monitor
./sv trade                                   # Manage broker connections and paper/gated orders
./sv cockpit                                 # Launch interactive terminal TUI cockpit
./sv web url|status|open|start|expose|unexpose # Manage local/Tailscale web dashboard & API
./sv help commands                           # Full command map
./sv help examples                           # Copyable CLI examples
```

### Web API & Dashboard (Local)
```bash
npm run api:dev       # Start HTTP/WebSocket API and built dashboard on http://127.0.0.1:8787
./start_local.sh      # Start backfill daemon + web API together (Ctrl-C stops both cleanly)
npm run dashboard:dev # Start Vite dev server with HMR for frontend development
curl -fsS http://127.0.0.1:8787/health
```

### Container Runtime (Docker Compose)
[`docker-compose.yml`](docker-compose.yml) + [`Dockerfile`](Dockerfile) run all services non-root (`node`, UID 1000) with `LIVE_TRADING="false"` and `SOVEREIGN_EXECUTION_AUTHORIZED="false"`:

```bash
docker compose up -d web
# Add profiles as needed:
docker compose --profile paper-alpaca --profile writer --profile monitoring up -d
```

| Profile | Service(s) | Purpose |
|---|---|---|
| *(default)* | `web` (`sv-web`) | HTTP/WebSocket API & dashboard on `${SOVEREIGN_WEB_BIND:-127.0.0.1}:8787` |
| `tailscale` | `tailscale` (`sv-tailscale`) | Opt-in Tailscale sidecar (`--profile tailscale`, tailnet-only default; funnel is never enabled implicitly) |
| `paper` | `paper-bot` (`sv-paper-bot`) | Internal simulated paper trading bot |
| `paper-alpaca` | `alpaca-paper-bot`, `feedd` | Alpaca paper bot + Go market feed daemon (`feedd-sock`) |
| `writer` | `backfill` (`sv-backfill`) | Scheduled market data backfill daemon |
| `monitoring` | `portfolio-monitor`, `host-health`, `host-backup` | Portfolio checks, host health, scheduled backups (`SOVEREIGN_BACKUP_DIR`) |
| `quant` | `quant` (`sv-quant`) | Periodic quant research harness |
| `search` | `searxng` (`sv-searxng`) | Optional SearXNG search sidecar on `127.0.0.1:8888` |

Persistent state lives in `./storage`, `./workspace`, and named Docker volumes (`feedd-sock`, `tailscale_state`, `searxng-config`, `searxng-cache`). See [Container Runtime](docs/runbooks/container-runtime.md) and [Release Promotion](docs/runbooks/release-promotion.md).

### Core Workflows
| Workflow | Entrypoint / Location | What It Does |
|---|---|---|
| **CLI & Terminal Cockpit** | `./sv` (`frontend/cli/main.ts`, `frontend/tui/`) | Inspect system status, run scorecards, backtests, and interactive TUI monitoring. |
| **Data Ingestion & Storage** | `backend/data/`, `backend/scripts/data_ops/` | Fetch, validate, and store OHLCV market data in binary timeseries files (`storage/data/ts/`). |
| **Analytics & Risk Core** | `backend/cpp_core/` (`build/core/sovereign_wealth`) | C++20 technical indicators, backtesting, Monte Carlo resampling, and pre-trade risk checks. |
| **Research & Strategy Harness** | `backend/research/`, `npm run strategy:generate` | Indicator evaluation, regime/bias computation, and deterministic strategy testing. |
| **Web API & Dashboard** | `backend/api/app.ts`, `frontend/dashboard/` | Capability-gated HTTP/WebSocket API (port `8787`) and React 19 + Vite UI. |
| **Paper & Broker Execution** | `backend/execution/` | SHA-256 checksummed paper ledger and gated adapters (Alpaca, Polymarket, Gate.io, MT5). |
| **MCP Bridge** | `backend/mcp/` | Model Context Protocol server exposing read-only and policy-gated platform tools. |

### Testing & Verification
```bash
npm run test:prepare   # Seed offline master fixture
npm run hygiene        # Structure contract, secret pattern check, and tsc --noEmit
npm run test:core      # Build C++20 core and run CTest suite
npm run test:api       # Backend API contract tests
npm run test:cli       # CLI and TUI contract tests
npm run test:deploy    # Docker Compose and release promotion contract tests
npm test               # Default integration and security suite
```

---

## 5. Removal & Uninstall

Follow the tier that matches what you want to remove:

1. **Stop running services (preserves all data, logs, and credentials):**
   - Local processes: press `Ctrl-C` in the terminal running `npm run api:dev` or `./start_local.sh`.
   - Docker Compose:
     ```bash
     docker compose --profile tailscale --profile paper --profile paper-alpaca --profile writer --profile monitoring --profile quant --profile search down
     ```
2. **Remove build outputs and installed packages (preserves `storage/` and `.env`):**
   ```bash
   npm run clean
   rm -rf node_modules backend/*/node_modules frontend/dashboard/node_modules logs
   ```
3. **Remove Docker named volumes and locally built images:**
   > **Warning:** `-v` deletes named Docker volumes (`feedd-sock`, `tailscale_state`, `searxng-config`, `searxng-cache`).
   ```bash
   docker compose --profile tailscale --profile paper --profile paper-alpaca --profile writer --profile monitoring --profile quant --profile search down -v --rmi local
   ```
4. **Full uninstall & credential/data purge (destructive):**
   > **Warning:** Back up `storage/` (timeseries data, paper ledger, backups) and `.env` first if you want to keep historical records.
   ```bash
   rm -rf ~/.sovereign          # Removes CLI session.json and user_settings.json
   cd .. && rm -rf personal_finance_draft
   ```

---

## 6. Documentation

- [Contributing Guide](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)
- [Changelog](CHANGELOG.md)
- Runbooks:
  - [Local Build](docs/runbooks/local-build.md)
  - [Container Runtime](docs/runbooks/container-runtime.md)
  - [Release Promotion](docs/runbooks/release-promotion.md)
  - [Research & Auth Ownership](docs/runbooks/research-auth-ownership.md)

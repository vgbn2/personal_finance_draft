# Sovereign Trading Research Platform

[![CI Verification](https://img.shields.io/badge/CI-Passing-brightgreen?style=flat-square&logo=githubactions&logoColor=white)](.github/workflows/test.yml)
[![Version](https://img.shields.io/badge/version-v1.8.4-blue?style=flat-square)](package.json)
[![Discussions](https://img.shields.io/badge/discussions-active-success?style=flat-square&logo=github)](https://github.com/vgbn2/personal_finance_draft/discussions)
[![Documentation Health](https://img.shields.io/badge/docs-100%25_clean-brightgreen?style=flat-square&logo=gitbook&logoColor=white)](docs/README.md)
[![Runtime Node](https://img.shields.io/badge/node.js-%3E%3D20.0.0-339933?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![Core C++](https://img.shields.io/badge/C%2B%2B-20-00599C?style=flat-square&logo=cplusplus&logoColor=white)](backend/cpp_core/)
[![Frontend UI](https://img.shields.io/badge/frontend-React_19_+_Vite-61DAFB?style=flat-square&logo=react&logoColor=black)](frontend/dashboard/)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square)](LICENSE)
[![Zero Keys Required](https://img.shields.io/badge/auth-100%25_zero--key_offline-blueviolet?style=flat-square)](docs/how_to/zero_key_development_guide.md)

> **Institutional-grade quantitative research, packed binary timeseries engine, and multi-broker execution platform.**  
> Built with C++20 for SIMD-accelerated backtesting and packed binary timeseries indexing, Node.js for high-throughput asynchronous execution pipelines, and React 19 for real-time portfolio visualization.

---

## Polyglot Division of Labor

The platform enforces a strict separation of concerns across compiled systems code, asynchronous orchestration, and reactive presentation:

| Tier | Language / Toolchain | Primary Responsibilities | Memory & Latency Profile |
|---|---|---|---|
| **High-Throughput Analytics & Risk** | **C++20** (CMake 3.20+, GCC 13+ / Clang 17+) | • Packed 48-byte IEEE-754 binary timeseries merger (`BinaryTsMerger`)<br>• $O(1)$ memory streaming candle ingestion ($<5\text{ MB}$ RSS)<br>• Monte Carlo bootstrap resampling ($N=10,000$ iterations)<br>• Pre-trade risk validation gates and CTest test suite | Sub-millisecond execution ($<15\,\mu\text{s}$ per risk check), zero heap churn during streaming |
| **Control Plane & Broker Gateways** | **Node.js v20+** (ESM / CommonJS) | • Asynchronous market streaming router and multi-grain bar synthesizer<br>• Capability-gated HTTP API (Port 8787) with localhost auto-trust<br>• Double-entry virtual paper ledger with SHA-256 state chain<br>• Gated broker adapters: Alpaca, Polymarket CLOB, Gate.io, Deribit | Asynchronous non-blocking event loop, bounded 500-line scrollback buffers |
| **Forex / CFD Trade Bridge** | **TypeScript / MQL5** (MT5 TCP Bridge) | • Local TCP NDJSON streaming bridge (`127.0.0.1:8282`)<br>• AES-256-GCM encrypted credential vault with ephemeral login configs<br>• 64-bit `MagicCodec` bitmask strategy attribution (`ORDER_MAGIC`) | Sub-millisecond IPC loopback transport, fail-closed order rejection handling |
| **Terminal Operations Cockpit** | **Node.js CLI/TUI** | • Keyboard-driven interactive operations console (`sovereign_cli.js`)<br>• Real-time market monitoring grid across 4 asset families<br>• Live command execution with background process preemption | Low-overhead ANSI rendering, zero terminal flicker via differential diffing |
| **Institutional Dashboard** | **React 19 + Vite + TypeScript** | • Modularized quote health telemetry and latency tracking<br>• Lightweight-charts financial candlestick and depth visualization<br>• Zero-config loopback authentication (`local-operator` mode) | Pure client-side SPA, zero heavy component libraries, sub-second HMR |

---

## Live Terminal Cockpit Telemetry

Run `node frontend/cli-tui/sovereign_cli.js status` to inspect telemetry. The following is an existing sample, not current runtime proof; this path synchronization does not verify runtime behavior or the metrics below:

```text
=== SYSTEM STATUS & HEALTH ===
Compute Engine:   native-cpp20 (healthy)
Storage Mode:     binary_ts (770 .bin files, 3609.39 MB) | Anti-OOM: PASS
Fetched At:       2026-10-29T10:37:18.408Z

[DATA QUALITY]
  State:            healthy
  Total Records:    41
  Usable Records:   22
  Rejected Records: 19
  Stale Records:    19
  Provider Errors:  0

[PORTFOLIO & BALANCES]
  Alpaca (Paper):   USD: $93245.75 | Equity: $98396.52 | Buying Power: $385656.84
  Polymarket:       Collateral: $0 | Equity: $0 (connected)
  Virtual Paper:    Balance: $100 | Open Cost: $0
  MT5 (Demo):       Bridge Disconnected
  Deribit (Options): BTC: 0 | ETH: 0 | SOL: 0 (connected)
    Net Greeks (BTC): Δ 0.00 | Γ 0.00 | ν $0 | Θ $0/day | OI: 0
  Open Positions (6):
    - AAPL: 0.289 @ $345.564 (Val: $100.679 | PnL: +$0.81093)
    - BTCUSD: 0.0005985 @ $-42758.087 (Val: $47.956 | PnL: +$73.547)
    - INTC: 1 @ $119.95 (Val: $92.75 | PnL: $-27.2)
    - PLTR: 10 @ $132.809 (Val: $1996.8 | PnL: +$668.71)
    - SPY: 1.161 @ $771.196 (Val: $895.038 | PnL: $-0.32095)
    - TSLA: 5 @ $444.014 (Val: $2017.545 | PnL: $-202.524)

[RISK & PROP FIRM GUARD]
  Peak Equity:      $100000
  Current Drawdown: 1.60% (Limit: 30.00%)
  Gross Exposure:   $5150.769

Next Step: run demo for sample indicators, model comparison, and backtest
------------------------------------------------------------------------
```

---

## 1. System Architecture & Topology

```mermaid
flowchart TD
    EXT["External Market Data<br/>(Binance, Yahoo, Polymarket, Alpaca)"]
    INGEST["Ingestion & Validation Plane<br/>- shared/lib/market/validation.js<br/>- OHLCV bounds & timestamp ordering"]
    TS["Native Streaming Binary TS Engine<br/>- Packed 48-byte Float64 candle records<br/>- sovereign::BinaryTsMerger (C++20)<br/>- O(1) memory footprint (<5MB RSS)<br/>- storage/data/ts/{SYMBOL}_{TF}.bin"]

    EXT --> INGEST
    INGEST --> TS

    subgraph CoreTiers["Processing & Presentation Tiers"]
        CLI["CLI / TUI<br/>frontend/cli-tui/"]
        API["Native Node.js HTTP API<br/>backend/api/ (Port 8787)<br/>Capability-Gated RBAC"]
        DASH["React 19 Dashboard<br/>frontend/dashboard/<br/>Vite + Charts UI"]
        CPP["C++20 Analytics & Core<br/>- Fast Backtesting<br/>- Risk Validation (35 CTests)<br/>backend/cpp_core/"]
        STRAT["Strategy Engine<br/>- Indicators & Features<br/>- Regime Detection"]
    end

    TS --> CLI
    TS --> API
    TS --> CPP
    TS --> STRAT
    API --> DASH

    POLICY["Runtime Policy & Safety Boundaries<br/>- shared/lib/settings/runtime_policy<br/>- Position sizing & Max drawdown gate"]
    CLI --> POLICY
    CPP --> POLICY
    STRAT --> POLICY

    PAPER["Simulated Virtual Ledger<br/>- Checksum-chained paper ledger<br/>- 100% Zero-Key, simulated cash<br/>backend/execution/src/paper_ledger.js"]
    GATEWAY["Gated Production Gateway<br/>- Alpaca, Gate.io, Polymarket, MetaTrader 5<br/>- Isolated VM (hpdesk-1)<br/>- Hardware PIN & Token Auth"]

    POLICY --> PAPER
    POLICY --> GATEWAY
```

---

## 2. Fast-Start for Developers & Contributors

### Stack & Zero-Key Boundary Truth
- **Runtime Stack**: Pure **Node.js (v20+)** and **C++20 (CMake 3.20+)**.
- **NO Python Virtual Environments (`venv`)**: Python is not part of the runtime or testing lifecycle.
- **Zero-Key Development**: All tests, backtests, and research workflows run **100% locally with zero external API keys** against recorded fixtures and virtual paper ledgers.

### Hardware Sizing & Operating System Requirements
- **RAM**: **6 GB** recommended baseline (4 GB minimal for headless web/paper, 8–16 GB for full-universe backfills).
- **Storage**: **40 GB SSD (NVMe / SATA)** for container layers, binary time-series files (`storage/data/ts/*.bin`), and SQLite caches.
- **CPU**: **2–4 cores / vCPUs** (x86_64/amd64 with AVX2 or SSE4.2 SIMD support).
- **Operating System**: **OS-Agnostic Docker Runtime**. Runs on any Linux distribution (Debian, Alpine, Ubuntu, Arch, Fedora, Rocky), Proxmox LXC containers (with nesting), Proxmox VMs, macOS, or Windows WSL2. **Ubuntu is NOT a requirement**.

### Docker Prerequisite (Docker Engine + Compose v2)

The Docker path (Section G) needs Docker Engine 24+ and the Compose v2 plugin. Native development needs Node 20+, CMake 3.20+ and a C++20 compiler instead.

```bash
# 1. Inspection/Probe
docker --version && docker compose version   # both must print; `docker-compose` v1 is unsupported

# 2. Remediation (Debian/Ubuntu/Proxmox LXC; LXC needs `features: nesting=1,keyctl=1`)
curl -fsSL https://get.docker.com | sh       # official convenience script; installs engine + compose plugin
sudo usermod -aG docker "$USER"              # run docker without sudo (re-login required)

# 3. Verification
docker run --rm hello-world

# 4. Rollback
sudo apt-get purge -y docker-ce docker-ce-cli containerd.io docker-compose-plugin docker-buildx-plugin
```

**Web Bind Interface (`SOVEREIGN_WEB_BIND`)**: `docker-compose.yml` publishes the web API on `${SOVEREIGN_WEB_BIND:-127.0.0.1}:8787:8787`. Leave `SOVEREIGN_WEB_BIND=127.0.0.1` (loopback default) for local-only access or Tailscale Serve; set it to a specific LAN/container/VPN IP (for example `SOVEREIGN_WEB_BIND=10.99.0.100`) only when binding to a private interface is intentional.

### 1-Command Automated Setup Flow

```text
                      git clone <repo>
                             │
                             ▼
                     npm run setup:dev
                             │
            ┌────────────────┼────────────────┐
            │                │                │
            ▼                ▼                ▼
     Generates safe    Installs all     Compiles C++20    Seeds Master Test
     local .env with   workspace deps   native engine     Fixture to cache
     dummy keys        (root, api, UI)  (CMake Release)   (last_fetch.json)
            │                │                │                   │
            └────────────────┼────────────────┴───────────────────┘
                             │
                             ▼
         [Pristine Local Development Environment Ready]
```

```bash
# Automated setup (does everything in one go)
npm run setup:dev
```

### Manual Step-by-Step Alternative

```bash
# 1. Clone the repository
git clone <repository-url>
cd sovereign-trades

# 2. Copy the default environment template (contains safe local defaults & dummy keys)
cp .env.example .env

# 3. Install packages across workspaces
npm install
npm install --prefix backend/api
npm install --prefix backend/execution
npm install --prefix backend/mcp_server
npm install --prefix frontend/dashboard

# 4. Build the native C++ core engine & seed master test fixture
npm run native:build
npm run test:prepare

# 5. Run test verification (all pass with zero external credentials)
npm run test:data
npm run test:structure
npm run test:core
```

### Updating Packages & the C++ Backend

Run from the repository root; save existing work before changing dependency files:

```bash
# Inspect available npm dependency updates
npm outdated --workspaces --include-workspace-root

# Update within declared ranges, rebuild/test C++, then run Node.js tests
npm run svconsole-update

# Review dependency changes before committing
git diff -- '**/package.json' package-lock.json
```

`svconsole-update` preserves project/user/global `.npmrc` install-script policy and stops at the first failed stage; it does not roll back dependency changes already made. Run it through `npm run` as shown above.

`npm update` does not upgrade CMake, the C++ compiler or system libraries; manage those through your operating system's package manager. The native core uses C++20 and optional system OpenMP. External ONNX Runtime is disabled by the default native build; its opt-in version is pinned in `backend/cpp_core/CMakeLists.txt` and requires a reviewed source change to upgrade. `npm run test:core` rebuilds the current C++ source—it does not fetch newer source or upgrade dependencies. Major npm upgrades and `npm audit fix --force` require separate compatibility review.

### MetaTrader 5 (MT5) Setup (Optional for Forex/CFD Execution)

MT5 is strictly optional. Core backtesting, data pipelines, C++ analytics, Alpaca, and Polymarket run zero-key with no MT5 or Wine installed.

When MT5 execution is desired (demo or live accounts):

#### Option A: One-Command Headless Docker (Recommended for Linux / Servers / Proxmox)
```bash
# Starts headless Wine 9.x + Xvfb + MetaTrader 5 with auto-attached bridge EA
docker compose up -d sv-mt5
```

#### Option B: Host Installation (Linux Wine or Native Windows)
1. **Install MT5 Terminal**:
   - **Linux (Wine)**: Install Wine 9+, download your broker's `mt5setup.exe`, and run `wine mt5setup.exe`.
   - **Windows**: Install MetaTrader 5 via the official installer.
2. **Install & Compile Sovereign Bridge EA**:
   ```bash
   # Auto-detects terminal data directories, installs SovereignTradeBridge.mq5, and compiles .ex5
   node backend/scripts/verification/mt5_bridge_install.js
   ```
3. **Configure & Verify Account**:
   ```bash
   # Add encrypted account credentials to vault (AES-256-GCM)
   node frontend/cli-tui/sovereign_cli.js mt5 profile add --slot test

   # Run doctor diagnostics to verify terminal binary, bridge EA, and credentials
   node frontend/cli-tui/sovereign_cli.js mt5 doctor --slot test

   # Launch terminal with ephemeral auto-login config
   node frontend/cli-tui/sovereign_cli.js mt5 connect --slot test
   ```

For detailed protocol specifications, fail-closed risk checks, and Wine troubleshooting, see [MT5 Trade Bridge Guide](docs/how_to/mt5_trade_bridge.md).

---

## 3. Sovereign TUI & CLI Navigation Guide

Sovereign provides a terminal cockpit and headless CLI interface through `frontend/cli-tui/sovereign_cli.js`.

### Interactive Terminal Cockpit (TUI)

Launch the interactive graphical terminal interface:
```bash
node frontend/cli-tui/sovereign_cli.js
```

| Pane / Section | Displayed Components | Navigation Controls |
|---|---|---|
| **Header Bar** | Console v1.0, Backend ●, Cache ◐, Quotes ◐, System Clock | `q` / `Ctrl+C`: Quit cockpit |
| **Categories (Left Pane)** | 1. Operational Dashboard<br>2. Data & Backfill<br>3. Tools (C++ Core)<br>4. Research & Backtest<br>5. AI & Machine Learning<br>6. Execution & Trading<br>7. Prediction Markets<br>8. Settings & Preferences<br>9. Account & Auth | `↑`/`↓`: Select category<br>`Tab`: Switch to/from Chat |
| **Command & Flag Panel (Center Pane)** | Command list with inline subcommands and flags.<br>Symbol picker modal with market filtering tabs: `[ALL]`, `[CRYPTO]`, `[FX]`, `[COMMODITIES]`, `[INDICES]`, `[EQUITIES]` | `Enter`: Execute command / enter flag<br>`[` / `]`: Cycle market filter<br>`Esc`: Back out / return to flags |
| **Live Command Output (Right Pane)** | Non-blocking live streaming output (`[Running in background]`) with process preemption and page scrolling | `PgUp` / `PgDn`: Scroll output<br>`End`: Jump to live tail<br>`Ctrl+X` / `Esc`: Abort running task |

#### TUI Keyboard Controls & Navigation
- **`↑` / `↓` Arrow Keys**: Navigate between categories, commands, sub-options, and parameter selectors.
- **`Enter`**: Select item or trigger execution (runs in background without locking interface).
- **`Tab`**: Toggle focus between Category/Command navigation and the bottom AI Chat input bar.
- **`[` / `]`**: Cycle market family filters (`ALL`, `CRYPTO`, `FX`, `COMMODITIES`, `INDICES`, `EQUITIES`) inside the symbol picker modal.
- **`PgUp` / `PgDn` / `Home` / `End`**: Scroll through output buffer with line-range indicators (e.g. `[lines 1-15/23]`).
- **`Ctrl+X` / `Esc`**: Cancel running background task or back out of sub-menus.
- **`q` / `Ctrl+C` (x2)**: Gracefully disconnect and exit the terminal cockpit.

---

### Headless CLI Subcommand Reference

Every TUI capability can be invoked headlessly in CI/CD pipelines, background scripts, or cron daemons:

```bash
# Pattern: node frontend/cli-tui/sovereign_cli.js <command> [subcommand] [flags]
```

| Category | Command | Primary Flags | Purpose & Subsystem |
|---|---|---|---|
| **Operational** | `status` | `--json`, `--debug` | Display rich multi-broker portfolio balances (Alpaca, Polymarket, MT5, Virtual Paper), open positions, prop firm risk metrics (drawdown % vs 30% limit, gross exposure), and System Doctor diagnostics. |
| | `watch` | `--interval <mins>`, `--interval-secs <sec>`, `--once` | 4-family live market streaming grid (Crypto, FX, Commodities, Indices) with 30s live intervals, directional price deltas (`▲`/`▼`), and sub-second quote feeds. |
| | `cockpit` | `--limit <n>`, `--interval <sec>` | Live console monitoring table of assets, spreads, and indicators. |
| | `doctor` | `--full`, `--fix` | Diagnostic check of toolchains, dependencies, permissions, and caches. |
| | `web` | `url\|status\|open\|start\|expose\|unexpose`, `--funnel`, `--confirm`, `--port <port>`, `--json` | Resolve dashboard URL, probe `/health`, open in browser, start `backend/api/app.ts`, or manage Tailscale Serve/Funnel (`--funnel` requires `SOVEREIGN_ALLOW_LOCAL_GUEST=false` and `--confirm`). |
| | `kill-switch` | `--action engage\|disengage` | Instant safety circuit breaker halting all outbound broker orders. |
| **Data & Feeds** | `ingest` | `--family <fam>`, `--symbol <sym>`, `--timeframe <tf>`, `--background` | Ingest raw OHLCV market feeds from Binance, Yahoo, or Polymarket in parallel across 7 asset families. |
| | `backfill` | `--days <n>`, `--symbol <sym>` | Fetch historical market bars and append to binary TS files. |
| | `backfill-daemon` | `--once`, `--concurrency <n>` | Continuous background market data synchronization worker with parallel crypto & equities lanes. |
| | `intraday-rollup` | `--family <fam>`, `--timeframes 15m,1h` | Synthesize higher timeframe bars from base 1m/5m binary data. |
| | `cache-clean` | `--dry-run`, `--ts` | Prune expired JSON cache buffers and orphaned temporary files. |
| **C++ Analytics** | `backend stats` | `--file <csv>`, `--json` | Query equity curve statistics, Sharpe/Sortino ratios, and drawdown analysis from backtest runs. |
| | `backend correlation` | `--symbols <syms>`, `--timeframe <tf>`, `--max-bars <n>` | Fast Pearson cross-asset correlation matrix calculation. |
| | `backend visualize` | `--symbol <sym>`, `--timeframe <tf>`, `--window <n>` | Sigma band live rolling volatility visualization. |
| | `backend chart` | `--symbol <sym>`, `--timeframe <tf>`, `--style candle\|line` | ASCII / ANSI candlestick and line OHLCV price chart with volume subplot. |
| **Research & ML** | `bt` *(or `backtest`)* | `--strategy <yaml>`, `--timeframe <tf>`, `--days <n>` | Native C++20 quantitative backtest with Monte Carlo bootstrap resampling. |
| | `mass-bt` | `--timeframes 5m,1h,1d`, `--position-size-pct 0.1` | Run full strategy matrix cross-evaluations across all timeframes with pruned strategy token hashes. |
| | `strategy explore` | `--once`, `--interval <mins>` | Autonomous AI alpha discovery: 6D hypercube parameter generation. |
| | `ml-predict` | `--symbol <sym>`, `--model svm` | Run rolling Support Vector Machine (SVM) directional regime classifiers. |
| | `optimize` | `--strategy <yaml>`, `--timeframe <tf>` | Grid/Bayesian parameter optimization over historical feature matrices. |
| | `edge-decay` | `--strategy <yaml>`, `--timeframe <tf>` | Rolling window alpha degradation and parameter stability analysis. |
| **Trading & Gateways** | `positions` | `--json` | Inspect virtual sub-positions ledger and broker reconciliation state. |
| | `paper` | `--strategy <yaml>`, `--symbol <sym>` | Run zero-capital simulated strategy execution against virtual paper ledger. |
| | `trade` | `--symbol <sym>`, `--side buy\|sell`, `--qty <n>` | Gated broker order submission (requires central-host profile and PIN auth). |
| | `polymarket` | `--action order\|cancel\|positions` | Dispatch prediction market probability token trades to Polymarket CLOB. |
| | `mt5 doctor` | `--slot <slot>` | Verify MT5 terminal binary, TCP port 8282, and profile vault status. |
| | `mt5 profile` | `list\|add\|remove` | Manage AES-256-GCM encrypted MT5 credential slots (`propfirm`, `test`, `live`). |
| | `mt5 connect` | `--slot <slot>`, `--headless` | Launch MT5 terminal with ephemeral config and establish TCP bridge. |
| | `mt5 buy\|sell` | `--symbol <sym>`, `--lots <n>` | Execute forex/CFD market orders with `MagicCodec` strategy attribution. |

---

## 4. Subsystem Feature Matrix & Capabilities Breakdown

### Subsystem Feature Index

| Feature Subsystem | Key Capabilities & Architecture | Primary Files & Owners | Load Index | Spec & Architecture Ref |
|---|---|---|:---:|---|
| **Binary Timeseries Engine** | • Packed 48-byte IEEE-754 binary records (`SOVT` format)<br>• $O(A+B)$ streaming two-pointer merger with $<5\text{MB}$ RSS<br>• Zero-allocation in-memory circular ring buffers<br>• Multi-resolution rollup synthesizer (`1m` $\to$ `5m`, `15m`, `1h`, `1d`) | `backend/cpp_core/src/data/binary_ts_merger.cpp`<br>`shared/lib/market/validation.js`<br>`storage/data/ts/*.bin` | **2/10** | [02. Data Pipeline & Storage](docs/engineering/architecture/02_DATA_PIPELINE_AND_STORAGE.md) |
| **Native Backtester & Monte Carlo** | • `FrameBacktester` dual execution: Binary Bars & Feature Frames<br>• Realistic execution slippage drag ($P_{\text{entry}} = P_{\text{close}} \cdot (1 + \text{cost\_bps}/10000)$)<br>• PRNG bootstrap resampling ($N=10,000$ iterations) for Sharpe, Sortino, VaR<br>• 35/35 native C++ CTest test suite | `backend/cpp_core/src/backtest/`<br>`build/core/sovereign_wealth` | **8/10** | [03. Native Core & Backtester](docs/engineering/architecture/03_NATIVE_CORE_AND_BACKTESTER.md) |
| **Autonomous Alpha & ML Workbench** | • Autonomous parameter space explorer over 6D hypercube $[0, 1]^6$<br>• Normalized Manhattan novelty filter ($D_H \ge 0.50$) & SHA-256 fingerprinting<br>• Rolling feature matrix synthesis with SVM decision boundaries<br>• Model Context Protocol (MCP) JSON-RPC tool interface for Claude / LLMs | `tools/strategies/auto_strategy_explorer.js`<br>`backend/mcp_server/index.ts`<br>`configs/strategies/automated/` | **5/10** | [04. Quantitative Alpha & ML](docs/engineering/architecture/04_QUANTITATIVE_ALPHA_AND_ML_WORKBENCH.md) |
| **Sub-Positions Virtual Ledger** | • Multi-strategy virtual accounting ledger on shared symbols<br>• Deterministic client order signatures (`strat_<id>_<tf>_<ts>_<hex>` / `manual_cli_...`)<br>• Physical-to-virtual broker reconciliation: $Q_{\text{Broker}} = \sum q_k + q_{\text{[MANUAL]}}$<br>• Microsecond ($<15\mu\text{s}$) pre-trade risk circuit breaker & step sizing clamp | `shared/lib/runtime/sub_positions_ledger.js`<br>`backend/execution/src/adapters/alpaca_adapter.ts`<br>`backend/cpp_core/src/risk/` | **2/10** | [05. Execution & Risk](docs/engineering/architecture/05_EXECUTION_SUB_POSITIONS_AND_RISK.md) |
| **Prediction Markets & CLOB Archive** | • Dual-stream Polymarket Gamma REST & CLOB WebSocket feeds<br>• Sub-second Level 2 orderbook snapshot JSONL archiving<br>• Double-entry virtual paper ledger with rolling SHA-256 state digest verification<br>• Binary outcome oracle settlement and Kelly criterion staking math | `shared/lib/market/polymarket_history.js`<br>`backend/execution/src/paper_ledger.js`<br>`storage/data/archive/polymarket/` | **3/10** | [06. Prediction Markets](docs/engineering/architecture/06_PREDICTION_MARKETS_AND_ORDERBOOK_ARCHIVE.md) |
| **Zero-Trust Security & Deployment** | • Scoped RBAC capability model (`research:read`, `research:run`, `execution:paper`)<br>• 4-tier automated test execution DAG (`safety` $\to$ `structure` $\to$ `core` $\to$ `data`)<br>• Multi-container Docker Compose mesh with strict CPU/RAM quotas<br>• HPDesk Proxmox VM deployment topologies and Tailscale networking | `backend/mcp_server/lib/access_control.ts`<br>`infra/docker/docker-compose.yml`<br>`backend/api/app.js` | **2/10** | [07. Security & Deployment](docs/engineering/architecture/07_SECURITY_API_TESTING_DEPLOYMENT.md) |
| **Financial Engineering Primer** | • Distributed systems mental models for quantitative finance<br>• Limit order book (LOB) bid-ask queue depth and market order slippage traces<br>• Candlestick OHLCV anatomy and logarithmic vs arithmetic returns<br>• Portfolio math: Sharpe, Sortino, Calmar, Max Drawdown, and VaR equations | `docs/engineering/architecture/08_FINANCIAL_PRIMER_FOR_ENGINEERS.md` | **1/10** | [08. Financial Primer](docs/engineering/architecture/08_FINANCIAL_PRIMER_FOR_ENGINEERS.md) |
| **MetaTrader 5 Bridge & Trade Tree** | • Local TCP NDJSON streaming bridge (`127.0.0.1:8282`) to MQL5 EA<br>• AES-256-GCM profile vault (`storage/secrets/mt5/`) with ephemeral launch config<br>• 64-bit `MagicCodec` bitmask attribution (`ORDER_MAGIC`) without EA changes<br>• Multi-environment Wine / Windows / Docker (`sv-mt5`) headless execution | `backend/execution/src/adapters/mt5_adapter.ts`<br>`tools/mt5/SovereignTradeBridge.mq5`<br>`shared/lib/profiles/mt5_profiles.js` | **3/10** | [Broker Gateway Setup](docs/how_to/broker_gateway_setup.md) |

---

## 5. Environment & Secret Tiers

| Environment Tier | Access & Protection | Allowed Credentials / Mode |
|---|---|---|
| `development` (Default) | - Local machine & pull requests<br>- All branches & contributors | - ZERO SECRETS (100% keyless)<br>- Recorded fixtures & mock feeds |
| `hpdesk-paper` (Paper Trading) | - Staging / paper soak<br>- Restricted to main branch | - Free Alpaca Paper sandbox key<br>- Virtual Polymarket paper ledger |
| `production` (Restricted) | - Isolated host (`hpdesk-1`)<br>- Manual review approval required | - Real-money trading keys<br>- NEVER committed or sent to CI |

---

## 6. What You Can Do Immediately (Zero Keys Required)

### A. Run Quantitative Strategy Backtests
Execute local historical backtests with regime detection and feature extraction:
```bash
# Run strategy backtesting CLI
node frontend/cli-tui/sovereign_cli.js backtest --symbol BTC/USDT --timeframe 1h

# Run feature generator and data flow verification
npm run test:data
```

### B. Launch the Web Dashboard & Private API
Start the HTTP backend bridge and the React 19 + Vite dashboard:
```bash
# Terminal 1: Start backend API bridge (or via ./sv web start)
npm run api:dev

# Terminal 2: Start frontend dashboard
npm run dashboard:dev
```
Open **`http://localhost:3000`** in your browser.

Manage the web dashboard URL, health check, browser launch, and optional Tailscale exposure via `./sv web`:
```bash
./sv web url                                        # resolve URL: SOVEREIGN_WEB_URL -> remote config -> http://127.0.0.1:8787
./sv web status [--json]                            # HTTP GET <url>/health (exit 0 healthy, 1 unhealthy)
./sv web open                                       # check health, then open dashboard in default browser
./sv web start                                      # start backend/api/app.ts (SOVEREIGN_WEB_HOST=127.0.0.1, SOVEREIGN_WEB_PORT=8787)
./sv web expose [--port 8787]                       # tailnet-only Tailscale Serve (`tailscale serve --bg <port>`)
SOVEREIGN_ALLOW_LOCAL_GUEST=false ./sv web expose --funnel --confirm  # public Funnel (refused without BOTH auth & --confirm)
./sv web unexpose [--funnel]                        # reset Tailscale Serve (and Funnel with --funnel)
```

### C. Launch the Interactive Terminal Cockpit (TUI)
```bash
# Launch interactive TUI
node frontend/cli-tui/sovereign_cli.js

# Or inspect status directly
node frontend/cli-tui/sovereign_cli.js status --json
node frontend/cli-tui/sovereign_cli.js market monitor --limit 20 --json
```

### D. Trade on the Simulated Paper Ledger
Simulate prediction market orders and paper strategies without Polygon wallet credentials or real capital:
```bash
node frontend/cli-tui/sovereign_cli.js paper --strategy polymarket_sample
```

### E. Develop & Benchmark the Native C++20 Core
Modify C++ indicators, binary time-series stream mergers, or risk models:
```bash
# Rebuild native engine
npm run native:build

# Run all 35 CTest suites
npm run test:core
```

### F. Run the Autonomous AI Strategy Discovery Daemon & Overnight Quant Harness

Explore novel strategy parameter spaces, backtest against local tick fixtures via native C++20, and synthesize validated declarative YAML strategies:

```bash
# 1. Single exploratory cycle (Native JS + C++ backend)
node tools/agent/strategy_interval_generator.js --once

# 2. Continuous unattended overnight quant loop (Recommended: prevents reinventing the wheel)
# Prerequisites: OpenCode (`opencode`) or Antigravity (`agy`), tmux, and a local 9Router proxy.
npm run strategy:overnight

# Monitor overnight progress without waking terminal
tail -f /dev/shm/sovereign-quant.log

# Attach to live interactive session
tmux attach -t sovereign-quant   # (Ctrl+B then D to detach)
```

> **Why OpenCode / Antigravity as Prerequisites?**  
> Rather than reinventing agent harnesses from scratch with brittle Python/Redis daemons, Sovereign offloads the autonomous agent loop directly to standard LLM agent runners (`opencode` / `agy`) inside isolated, detached `tmux` sessions. Prompts and goals reside in `workspace/OVERNIGHT_GOAL.md`. Candidates must survive the dynamic notional floor ($\max(\$150, 0.7\% \times \text{equity})$), Sharpe $\ge 1.50$, and Max Drawdown $\le 20.0\%$ to be staged under `configs/strategies/automated/`.

### G. Docker Quickstart (Zero Local Tooling)
To run the complete platform (API, Web Dashboard, and C++ Core) in isolated containers without installing local compilers:
```bash
docker compose up -d --build            # builds the `runtime` image, starts `sv-web` on 127.0.0.1:8787
curl -s http://127.0.0.1:8787/health    # {"ok":true,"service":"sovereign-web"}
docker compose --profile paper up -d    # optional: paper bot (also: paper-alpaca, monitoring, quant, search, writer)
```

---

## 7. Repository Layout & Directory Taxonomy

| Path | Purpose & Ownership |
|---|---|
| `backend/cpp_core/` | C++20 analytics engine, risk checks, binary TS merger, CTest suite. |
| `frontend/cli-tui/` | Sovereign CLI entrypoints, TUI, and command handlers. |
| `backend/api/` | Private Express API, route access control, and web dashboard bridge. |
| `backend/execution/` | Broker gateways (Alpaca, Polymarket, Gate.io) & checksummed paper ledger. |
| `backend/mcp_server/`| Model Context Protocol (MCP) server exposing tools to Claude and AI agents. |
| `shared/lib/` | Shared domain logic: market storage, indicators, strategy runtime, risk models. |
| `frontend/dashboard/` | React 19 + Vite dashboard (source in `src/`, `dist/` is generated). |
| `configs/` | System environment manifest, asset mappings, risk policies, and categorized strategy registry (`curated/`, `automated/`, `fixtures/`). |
| `storage/data/` | Runtime disk storage: binary TS indices (`ts/`), JSON caches (`cache/`), paper trading state. |
| `tools/` | Domain-organized operator/developer utilities, including `agent/` (autonomous quant loop), `operational/` (Proxmox sync/deploy, health, backup), `mcp/`, `ml/`, `dev/`, and `mt5/` tooling; distinct from `backend/scripts/` and `tests/scripts/`. |
| `tests/` | Node.js integration, architecture contract, and safety test suites. |
| `docs/` | Canonical documentation hub (`docs/README.md`), 8-section architecture suite (`docs/engineering/architecture/`), specs, standards, and operational runbooks. |
| `workspace/` | Active project state (`STATE.md`), handoffs (`handoff/`), prompt logs, memory, governance (`governance/`), and protocols (`protocols/`). |

---

## 8. Choose Your Path & Documentation Map

- **Operator:** [Quickstart](docs/operational/guides/QUICKSTART.md) → [CLI Guide](docs/operational/guides/cli_quick_guide.md) → [Operations](docs/operational/guides/operations.md)
- **Contributor:** [Contributing](docs/operational/guides/CONTRIBUTING.md) → [GitHub Rulesets](docs/operational/guides/github_environment_and_rulesets.md) → [Architecture Overview](docs/engineering/architecture/01_ARCHITECTURE_AND_CODEBASE.md) → [Documentation Standard](docs/engineering/standards/documentation_standard.md)
- **Quantitative Researcher:** [Research Overview](docs/research/quant_research.md) → [Financial Primer for Systems Engineers](docs/engineering/architecture/08_FINANCIAL_PRIMER_FOR_ENGINEERS.md) → [Quantitative Alpha & ML Workbench](docs/engineering/architecture/04_QUANTITATIVE_ALPHA_AND_ML_WORKBENCH.md) → [Codebase Tour](docs/tutorials/00_quick_onboarding.md)
- **Core Systems & C++ Engineer:** [Native Core & Backtester Spec](docs/engineering/architecture/03_NATIVE_CORE_AND_BACKTESTER.md) → [Data Pipeline & Binary TS Storage](docs/engineering/architecture/02_DATA_PIPELINE_AND_STORAGE.md) → [Module Catalog](docs/modules/README.md)
- **Execution & Risk Engineer:** [Execution, Sub-Positions Ledger & Risk](docs/engineering/architecture/05_EXECUTION_SUB_POSITIONS_AND_RISK.md) → [Prediction Markets & Orderbook Archive](docs/engineering/architecture/06_PREDICTION_MARKETS_AND_ORDERBOOK_ARCHIVE.md)
- **Maintainer & Infrastructure:** [Security Policy](SECURITY.md) → [Code of Conduct](CODE_OF_CONDUCT.md) → [Security & Deployment Spec](docs/engineering/architecture/07_SECURITY_API_TESTING_DEPLOYMENT.md) → [Operational Soak Runbook](docs/OPERATIONAL_SOAK_RUNBOOK.md)

---

## 9. Testing & Verification

```bash
# Run core verification gates
npm run test:data        # Ingestion, indicators, backfill regression
npm run test:structure   # Repo structural contracts and hygiene
npm run test:core        # Native C++ analytics & CTest suite (35/35 tests)
npm run test:api         # Backend REST/WebSocket API contracts

# Full test suite
npm test

# Hygiene & documentation contracts
npm run hygiene
npm run audit:documentation
```

*Note: Tests use Node's native test runner (`tests/run_node_tests.js`). Do not use or install Jest/Mocha.*

---

## 10. Safety Boundary

Do not infer trading permission from the presence of an adapter, credential variable, menu item, test, paper account, or prior session record. Live-capital actions require explicit authorization and current operator review of runtime policy, kill switch, risk limits, credentials, account scope, and provider behavior. Nothing in this README authorizes an order, provider mutation, canonical-data write, host change, or deployment.

---

## 11. Codebase Review & Maintenance Strategy

The platform operates under a continuous review, refactoring, and maintenance protocol:

- **Review & Maintenance Campaign**: Low-coding, high-signal audit passes focused on hotspot profiling, memory bounds, and dependency hygiene across compiled C++20 core, broker gateways, private API bridges, and the React 19 UI.
- **Monorepo Lockfile Integrity**: All workspaces (`backend/api`, `backend/execution`, `backend/mcp_server`, `frontend/dashboard`) maintain lockfile parity with the root `package-lock.json` through unified root-level Dependabot management.
- **Scoped Semver Progression**: Routine `feat(...)` commits advance patch (`1.X.Y`); minor releases (`1.X.0`) are reserved for explicit milestone/platform scopes (`release`, `milestone`, `arch`, `platform`).
- **Zero-Cheat Testing Mandate**: Core suites (`test:core`, `test:data`, `test:structure`, `test:api`) execute keylessly and hermetically without mocked core paths, widened tolerances, or synthetic bypasses.
- **Durable Community & Architectural Memory**: Long-term technical memory and roadmap proposals are tracked in [GitHub Discussions](https://github.com/vgbn2/personal_finance_draft/discussions):
  - [Discussion #66: CI Stabilization & Dependabot Monorepo Alignment](https://github.com/vgbn2/personal_finance_draft/discussions/66)
  - [Discussion #67: Production-Grade CI/CD Modernization](https://github.com/vgbn2/personal_finance_draft/discussions/67)
  - [Discussion #69: Multi-Session Codebase Review & Maintenance Campaign](https://github.com/vgbn2/personal_finance_draft/discussions/69)

---

## 12. Acknowledgments & Credits

Sovereign Trading Research Platform builds upon foundational work across quantitative finance, open-source systems programming, and modern machine learning. We gratefully acknowledge:

### Open-Source Technologies & Engines
- **[Node.js](https://nodejs.org/)**: Asynchronous event loop powering the broker gateway multiplexer and private API bridge.
- **[C++20 & CMake](https://cmake.org/)**: Native compiled core for SIMD-accelerated binary timeseries merging and microsecond pre-trade risk evaluation.
- **[React](https://react.dev/) & [Vite](https://vitejs.dev/)**: Client-side reactive interface for real-time market data monitoring and portfolio telemetry.
- **[Lightweight Charts™](https://github.com/tradingview/lightweight-charts)**: High-performance financial charting library by TradingView.
- **[Model Context Protocol (MCP)](https://modelcontextprotocol.io/)**: Open specification for connecting autonomous AI agents with platform tools.

### Market Data & Broker APIs
- **[Binance API](https://binance-docs.github.io/apidocs/)**: High-frequency spot and perpetual market data feeds.
- **[Yahoo Finance](https://finance.yahoo.com/)**: Historical equities and indices market data.
- **[Alpaca Markets](https://alpaca.markets/)**: Commission-free paper and live equity brokerage execution API.
- **[Polymarket](https://polymarket.com/)**: Decentralized prediction market CLOB (Central Limit Order Book) and Gamma markets API.
- **[Gate.io](https://www.gate.io/) & [Deribit](https://www.deribit.com/)**: Crypto spot, futures, and options liquidity interfaces.
- **[MetaTrader 5](https://www.metatrader5.com/)**: Forex / CFD terminal execution bridge and MQL5 integration.

### Research, AI & Search Infrastructure
- **[Tavily Search API](https://tavily.com/)**: Real-time AI research search engine for macroeconomic intelligence and market sentiment analysis.
- **[Ollama](https://ollama.ai/)**: Local LLM serving infrastructure for zero-key autonomous agent hypothesis generation.

### Foundational Algorithms & Quantitative Literature
- **Kelly Criterion**: J. L. Kelly Jr., *A New Interpretation of Information Rate* (1956) — Optimal capital allocation under probabilistic edge.
- **Black-Scholes-Merton Model**: Fischer Black, Myron Scholes, and Robert C. Merton (1973) — Options pricing and Greeks analytical formulas.
- **Sortino & Sharpe Ratios**: Frank A. Sortino and William F. Sharpe — Downside-risk-adjusted and volatility-adjusted performance metrics.
- **Support Vector Machines (SVM)**: Corinna Cortes and Vladimir Vapnik (1995) — Hyperplane regime classification.
- **Random Forests**: Leo Breiman (2001) — Ensemble decision tree voting for robust predictive alpha.
- **Convolutional Neural Networks**: Yann LeCun et al. (1989/1998) — Spatial pattern recognition over 2D rolling feature frames.


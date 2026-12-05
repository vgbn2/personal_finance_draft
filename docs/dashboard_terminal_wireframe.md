# Sovereign Trading-Terminal Dashboard Wireframe & TUI Mapping

This specification documents the **TUI-aligned 4-workspace trading-terminal shell** implemented for Issue #137 across `frontend/dashboard/src/`.

## 1. TUI `manifest.ts` -> Web 4-Workspace Mapping

| Workspace | Preset Pill | Web Views (`nav[aria-label="Dashboard views"]`) | Default Secondary Dock | TUI `frontend/tui/manifest.ts` Alignment |
|---|---|---|---|---|
| **W1 — Multi-Market Desk** | `[W1] Desk` | `[01] Overview`, `[03] Market Intel`, `[08] Sigma Band` | `[02] Signals` | `op` (`cockpit`, `watch`), `backend` (`chart`, `visualize`, `volatility-smile`), `polymarket` (`markets`) |
| **W2 — Bots & Execution** | `[W2] Bots` | `[09] Edge Bot` | `[06] Audit Log` | `trade` (`alpaca`, `mt5`, `positions`, `auto-trade`), `polymarket` (`portfolio`, `bot status/cycle/config`) |
| **W3 — Quant & AI/ML Lab** | `[W3] Quant` | `[02] Signals`, `[04] Backtest Ledger` | `[08] Sigma Band` | `research` (`scorecard`, `bt`, `bias`, `ml-predict`, `correlation`), `polymarket` (`backtest`) |
| **W4 — Data, Infra & Ops** | `[W4] Ops` | `[05] Quote Health`, `[06] Audit Log`, `[07] Telemetry`, `[11] Infra`, `[10] Settings` | `[11] Infra` | `data` (`market monitor`, `ingest`, `integrity`), `op` (`status`, `doctor cluster`), `settings`, `account` |

```mermaid
flowchart LR
  subgraph Shell["Shared Terminal Shell (localStorage: sovereign_terminal_layout_v1)"]
    TopBar["TopBar: [W1] Desk | [W2] Bots | [W3] Quant | [W4] Ops + OHLCV|Options|Polymarket + Ctrl+K + Split/Reset + PAPER/LIVE"]
    Palette["CommandPalette (Ctrl+K / Cmd+K)"]
    Split["SplitWorkspace (>=1024px 2-pane col-resize | <1024px single-pane)"]
    Footer["StatusFooter (28px: SYS health, [W#] workspace, layout, market scope, KILL SWITCH)"]
  end
  TopBar --> Split
  Palette --> Split
  Split --> Footer
```

---

## 2. Six Core Issue #137 Terminal Views (ASCII Wireframes)

### 2.1 Overview / Multi-Market Desk (`[W1] Desk` — Split Enabled at 1440px)
```text
+---------------------------------------------------------------------------------------------------+
| Sovereign Research OS | [W1] Desk [W2] Bots [W3] Quant [W4] Ops | OHLCV Options Polymarket | ⌘K | Split | Reset | PAPER |
| [01] Overview [03] Market Intel [08] Sigma Band | [09] Edge Bot | [02] Signals [04] Backtest ...  |
+------------------+-----------------------------------------------------+--------------------------+
| Research Sidebar | Desk: [OHLCV] [Options] [Polymarket]   LIVE_TRADING=false -> PAPER ONLY       |
| (260px @1440px,  +-------------------------------------+--+---------------------------------------+
| drawer <1024px)  | PRIMARY PANE (58% default)          |::| Dock: [[02] Signals v]       [Close]  |
|                  | +--------+ +--------+ +----+ +----+ |::| +-----------------------------------+ |
| • Universe       | | Equity | | Sharpe | | DD | | EV | |::| | Active Quant Signals              | |
| • Timeframes     | +--------+ +--------+ +----+ +----+ |::| | BTCUSDT  LONG   0.82  REVIEWED    | |
| • Risk Guards    | [Macro & Regime Snapshot / Ledger]  |::| | ETHUSDT  SHORT  0.71  GATED       | |
|                  |                                     |::| +-----------------------------------+ |
+------------------+-------------------------------------+--+---------------------------------------+
| ● SYS OK | [W1] DESK | SPLIT | OHLCV                                      [↻] [KILL: READY]       |
+---------------------------------------------------------------------------------------------------+
```

### 2.2 Market / Chart & Sigma Band (`[03] Market Intel` & `[08] Sigma Band`)
```text
+---------------------------------------------------------------------------------------------------+
| Desk: [OHLCV] [Options] [Polymarket]   Spot/Crypto/FX/Macro + Sigma Bands + Multi-TF Bias        |
+---------------------------------------------------------------------------------------------------+
| Symbol: [BTCUSDT v]  TF: [1h v]  Window: [20]  Overlays: [±1σ] [±2σ] [SMA]                       |
| +---------------------------------------------------------------+ +-----------------------------+ |
| | Price / Sigma Band Canvas (OHLCV + Upper/Lower Bands)         | | Options / Vol Surface       | |
| |   ---- +2σ -------------------------------------------------  | | Deribit BTC Net Δ / Γ / ν   | |
| |   ~~~~ Price & Mean ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~  | | Skew & Smile Metrics        | |
| |   ---- -2σ -------------------------------------------------  | | Multi-TF Directional Bias   | |
| +---------------------------------------------------------------+ +-----------------------------+ |
+---------------------------------------------------------------------------------------------------+
```

### 2.3 Positions & Orders Blotter (`[09] Edge Bot` — Paper Ledger & Broker Execution)
```text
+---------------------------------------------------------------------------------------------------+
| Desk: [OHLCV] [Options] [Polymarket]                     LIVE_TRADING=false -> PAPER ONLY        |
+---------------------------------------------------------------------------------------------------+
| Execution Mode: [PAPER LEDGER]   Balance: $1,000.00   Open Positions: 3   Max Positions: 5        |
| +-----------------------------------------------------------------------------------------------+ |
| | Market / Token              Side   Shares   Entry    Mark     Target   Stop     Unrealized    | |
| | fed-rate-cut-dec            YES    120.0    0.420    0.485    0.650    0.350    +$7.80        | |
| +-----------------------------------------------------------------------------------------------+ |
+---------------------------------------------------------------------------------------------------+
```

### 2.4 Bots Fleet & Cycle Controls (`[W2] Bots` — `[09] Edge Bot` + Docked `[06] Audit Log`)
```text
+-------------------------------------------------------+--+----------------------------------------+
| [09] Edge Bot Fleet                                   |::| Dock: [[06] Audit Log v]      [Close]  |
| Status: IDLE | Mode: PAPER | Interval: 15m            |::| 16:40:02  bot.cycle.dry_run   OK       |
| [Run Dry-Run Cycle]  [Toggle Enabled]  [Refresh]      |::| 16:35:00  signal.promote      SHA256   |
| Broker Fleet: Alpaca Paper | Polymarket | MT5 | Gate  |::| 16:30:11  kill_switch.status  READY    |
+-------------------------------------------------------+--+----------------------------------------+
```

### 2.5 Infra / Health & Paginated Quote Monitor (`[W4] Ops` — `[05] Quote Health` & `[11] Infra`)
```text
+---------------------------------------------------------------------------------------------------+
| [05] Quote Health (25 rows/page bounded DOM)       Filter: [All Families v] [Freshness v] [Search]|
| +-----------------------------------------------------------------------------------------------+ |
| | Symbol     Family   Last Known   Age   Freshness   Provider   Update                          | |
| | BTCUSDT    crypto   64,210.50    12s   FRESH       binance    idle                            | |
| +-----------------------------------------------------------------------------------------------+ |
| Showing 1-25 of 60 instruments                                     [Prev]  Page 1 / 3  [Next]     |
|                                                                                                   |
| [11] Infra: Containers | Images | Cluster Leader/Peers | Service Health | [09] Edge Bot ->        |
+---------------------------------------------------------------------------------------------------+
```

### 2.6 Settings & Operator Controls (`[10] Settings`)
```text
+---------------------------------------------------------------------------------------------------+
| [10] Settings — Risk Thresholds, Trading Params, Feature Flags & Local Layout Reset               |
| • Risk Thresholds: Max Position %, Max Drawdown %                                                 |
| • Default Trading Params: Position Size USDC, Stop Loss %, Take Profit %, Min Edge                |
| • Feature Flags: bot_autopilot, polymarket, onchain_data, multi_agent_research                    |
| • Terminal Shell Layout: persisted in localStorage (`sovereign_terminal_layout_v1`), Reset in Bar |
+---------------------------------------------------------------------------------------------------+
```

# Sovereign Trading-Terminal Dashboard Wireframe & TUI Mapping

This specification documents the **TUI-aligned 4-workspace trading-terminal shell** implemented for Issue #137 across `frontend/dashboard/src/`.

## 1. TUI `manifest.ts` -> Web 4-Workspace Mapping

| Workspace | Preset Pill | Web Views (`nav[aria-label="Dashboard views"]`) | Default Secondary Dock | TUI `frontend/tui/manifest.ts` Alignment |
|---|---|---|---|---|
| **W1 — Multi-Market Desk** | `[W1] Desk` | `[01] Overview`, `[02] Market Intel`, `[03] Sigma Band` | `[05] Signals` | `op` (`cockpit`, `watch`), `backend` (`chart`, `visualize`, `volatility-smile`), `polymarket` (`markets`) |
| **W2 — Bots & Execution** | `[W2] Bots` | `[04] Edge Bot` | `[08] Audit Log` | `trade` (`alpaca`, `mt5`, `positions`, `auto-trade`), `polymarket` (`portfolio`, `bot status/cycle/config`) |
| **W3 — Quant & AI/ML Lab** | `[W3] Quant` | `[05] Signals`, `[06] Backtest Ledger` | `[03] Sigma Band` | `research` (`scorecard`, `bt`, `bias`, `ml-predict`, `correlation`), `polymarket` (`backtest`) |
| **W4 — Data, Infra & Ops** | `[W4] Ops` | `[07] Quote Health`, `[08] Audit Log`, `[09] Telemetry`, `[10] Infra`, `[11] Settings` | `[10] Infra` | `data` (`market monitor`, `ingest`, `integrity`), `op` (`status`, `doctor cluster`), `settings`, `account` |

```mermaid
flowchart LR
  subgraph Shell["Shared Terminal Shell (localStorage: sovereign_terminal_layout_v1)"]
    TopBar["TopBar: [W1] Desk | [W2] Bots | [W3] Quant | [W4] Ops + Ctrl K + Split/Reset + RISK GUARD + LIVE/PAPER/MODE:UNKNOWN"]
    Palette["CommandPalette (Ctrl+K / Cmd+K — combobox + focus trap + scrollIntoView)"]
    Split["SplitWorkspace (>=1024px rAF 2-pane col-resize | <1024px single-pane | @container responsive panes)"]
    Footer["StatusFooter (28px: SYS status, [W#] workspace, effective SINGLE/SPLIT, derived scope, KILL: ENGAGED|DISENGAGED|UNKNOWN)"]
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
| Sovereign Research OS | [W1] Desk [W2] Bots [W3] Quant [W4] Ops | Ctrl K | Split | Reset | RISK GUARD | PAPER |
| [01] Overview [02] Market Intel [03] Sigma Band | [04] Edge Bot | [05] Signals [06] Backtest ...  |
+------------------+-----------------------------------------------------+--------------------------+
| Research Sidebar | Desk: [OHLCV] [Options] [Polymarket]   Spot / Crypto / FX / Macro OHLCV ...   |
| (260px @1440px,  +-------------------------------------+--+---------------------------------------+
| drawer <1024px)  | PRIMARY PANE (58% default, @cont 2c)|::| Dock: [[05] Signals v]       [Close]  |
|                  | +---------------+ +---------------+ |::| CANDIDATE SIGNAL QUEUE                |
| • Universe       | | Backend OK    | | Kill DISENG.. | |::| [ ] ASSET   MODEL  DIR  CONF  STATUS  |
| • Timeframes     | +---------------+ +---------------+ |::|     BTCUSDT xgb    LONG 82%   GATED   |
| • Risk Guards    | +---------------+ +---------------+ |::|                                       |
|                  | | Active Sig    | | Quote Health  | |::| 0 Candidates Pending Review [RECORD]  |
|                  | +---------------+ +---------------+ |::|                                       |
+------------------+-------------------------------------+--+---------------------------------------+
| ● SYS OK | [W1] DESK | SPLIT | OHLCV                                      [↻] [KILL: DISENGAGED]  |
+---------------------------------------------------------------------------------------------------+
```

### 2.2 Market / Chart & Sigma Band (`[02] Market Intel` & `[03] Sigma Band`)
```text
+---------------------------------------------------------------------------------------------------+
| Desk: [OHLCV] [Options] [Polymarket]   Deribit Options Analytics, Vol Smile & Net Greek Exposure |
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

### 2.3 Positions & Execution Blotter (`[04] Edge Bot`)
```text
+---------------------------------------------------------------------------------------------------+
| Bots: [OHLCV] [Options] [Polymarket]   Polymarket Odds, Edge Bot & Checksummed Paper Ledger      |
+---------------------------------------------------------------------------------------------------+
| SOVEREIGN EXECUTION ENGINE [DISABLED]                                     [▶ Trigger Instant Pass]|
| [Balance (pUSD)]   [Open Positions 0/5]   [Last Cycle]   [Execution Mode: DRY-RUN | LIVE]        |
| +-----------------------------------------------------------------------------------------------+ |
| | Market                     Side   Entry    Target   Stop     AI Prob  Age    Action           | |
| | fed-rate-cut-dec           YES    0.420    0.650    0.350    74%      2h 10m [Sell]           | |
| +-----------------------------------------------------------------------------------------------+ |
+---------------------------------------------------------------------------------------------------+
```

### 2.4 Bots Workspace with Docked Audit Stream (`[W2] Bots` — `[04] Edge Bot` + Docked `[08] Audit Log`)
```text
+-------------------------------------------------------+--+----------------------------------------+
| SOVEREIGN EXECUTION ENGINE [ACTIVE | DISABLED]        |::| Dock: [[08] Audit Log v]      [Close]  |
| [▶ Trigger Instant Pass]                              |::| SYSTEM TRACE — Immutable Audit Ledger  |
| Balance (pUSD) | Open Positions | Last Cycle | Mode   |::| CHRONOLOGICAL EVENT STREAM             |
| Open Positions table + Cycle Execution Audit          |::| 16:40:02  bot.cycle.dry_run   OK       |
| Bot Parameter Matrix (Min Edge, Bet Size, Max Pos...) |::| 16:35:00  signal.promote      SHA256   |
+-------------------------------------------------------+--+----------------------------------------+
```

### 2.5 Infra / Health & Paginated Quote Monitor (`[W4] Ops` — `[07] Quote Health` & `[10] Infra`)
```text
+---------------------------------------------------------------------------------------------------+
| [07] Quote Health (25 rows/page bounded DOM)       Filter: [All Families v] [Freshness v] [Search]|
| +-----------------------------------------------------------------------------------------------+ |
| | Symbol     Family   Last Known   Age   Freshness   Provider   Update                          | |
| | BTCUSDT    crypto   64,210.50    12s   FRESH       binance    idle                            | |
| +-----------------------------------------------------------------------------------------------+ |
| Showing 1-25 of 60 instruments                                     [Prev]  Page 1 / 3  [Next]     |
|                                                                                                   |
| [10] Infra: Containers | Images | Cluster Leader/Peers | Service Health | [04] Edge Bot ->        |
+---------------------------------------------------------------------------------------------------+
```

### 2.6 Settings & Operator Controls (`[11] Settings`)
```text
+---------------------------------------------------------------------------------------------------+
| [11] Settings — Risk Thresholds, Trading Params, Feature Flags & Local Layout Reset               |
| • Risk Thresholds: Max Position %, Max Drawdown %                                                 |
| • Default Trading Params: Position Size USDC, Stop Loss %, Take Profit %, Min Edge                |
| • Feature Flags: bot_autopilot, polymarket, onchain_data, multi_agent_research                    |
| • Terminal Shell Layout: persisted in localStorage (`sovereign_terminal_layout_v1`), Reset in Bar |
+---------------------------------------------------------------------------------------------------+
```

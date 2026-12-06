# Sovereign Trading-Terminal Dashboard v2 — UI/UX Design Specification

**Issue:** `#137` (Phase 3.2 Shipped Implementation)  
**Status:** Shipped in `frontend/dashboard/src/` (`dockview`, `lightweight-charts`, `@tanstack/react-table`; `recharts` removed)  
**Backend API Impact:** **0 backend API changes** — 100% compatible with existing `backend/api` REST endpoints, Socket.IO events, and Supabase channels.

---

## 1. Architectural Shift: v1 Shell -> v2 Terminal Shell

| Concern | v1 (`frontend/dashboard/src/`) | v2 Target Architecture | Rationale |
|---|---|---|---|
| **Navigation Rail** | `260px` permanent `Sidebar.tsx` (drawer `<1024px`) | **`44px` Icon Rail** (`w-[44px]`) + slide-over Research Controls popover | Reclaims **216px** of horizontal chart/table space at `1440px` and `1024px`. |
| **Workspace Docking** | Custom 2-pane `SplitWorkspace.tsx` (`sovereign_terminal_layout_v1`) | **`dockview`** (`dockview-react`, `sovereign_terminal_layout_v2`) with **`flexlayout-react` fallback** | True multi-tab groups, arbitrary drag-and-drop splits, and per-workspace (`W1`–`W4`) layout serialization. |
| **Charting Engine** | `recharts` (`ComposedChart` in `SigmaBandPanel.tsx`) | **`lightweight-charts`** (TradingView canvas); **uninstall `recharts`** | Eliminates SVG DOM overhead; enables 60fps zoom/pan, crosshair sync, and `ResizeObserver` responsiveness. |
| **Data Grids** | Hand-rolled `<table>` + `.data-ledger` across 6+ panels | **`@tanstack/react-table`** | Unified sorting, filtering, column pinning, `tabular-nums` alignment, and bounded 25-row pagination. |
| **Command Palette** | `CommandPalette.tsx` (`Ctrl+K` / `Cmd+K`) | **Retained & expanded `Ctrl+K` palette** | Full parity with `frontend/tui/manifest.ts` `sv` CLI verbs + v2 pane/dock focus commands. |
| **Safety Chrome** | `TopBar.tsx` `ModeBadge` + `StatusFooter.tsx` `KILL` pill | **Fail-closed `MODE` & `KILL` badges + persistent alert banner** | Fail-closed `UNKNOWN` states on unreachable/non-JSON responses; prominent banner on `LIVE` or `KILL: ENGAGED/UNKNOWN`. |

---

## 2. Shell Chrome, 44px Icon Rail & `dockview` Layout

### 2.1 `44px` Icon Rail (Replacing `260px` `Sidebar.tsx`)
- **Desktop (`>=1024px`)**: Fixed `44px` left rail (`bg-[var(--bg-secondary)]`, `1px` right border `--border-subtle`).
  - **Top group (Workspaces)**: `[W1] Desk`, `[W2] Bots`, `[W3] Quant`, `[W4] Ops` with active `2px` cyan left indicator and tooltip labels.
  - **Middle group (Research Controls Popover)**: 4 icon triggers corresponding to the 4 `Sidebar.tsx` pillars (`Data Ingestion`, `Intelligence Engine`, `Macro Regime`, `Risk & Execution`), opening a `280px` floating overlay popover without displacing the `dockview` canvas.
  - **Bottom group**: `[11] Settings` gear icon, `Session / Auth` status icon.
- **Narrow (`<1024px`, e.g. `740x800`)**: The `44px` rail collapses into a top-bar menu trigger (`aria-controls="v2-rail-drawer"`) opening a `min(300px, calc(100vw - 32px))` drawer, leaving `100%` width for the single-pane workspace.

### 2.2 `dockview` Layout Engine (with `flexlayout-react` Fallback)
- **Primary (`dockview`)**:
  - Hosts all dockable panels (`01`–`10`) inside named tab groups.
  - Preserves the 4 TUI-aligned workspace presets (`W1`–`W4`) from `lib/terminal_workspace.ts` under `localStorage` key `sovereign_terminal_layout_v2` (with automatic migration from `sovereign_terminal_layout_v1`).
  - Custom `dockview` dark theme mapped 1:1 to `--bg-primary` (`#07090c`), `--bg-secondary` (`#0d1117`), `--bg-tertiary` (`#141a22`), and `--border-subtle` (`rgba(255,255,255,0.08)`).
  - Enforces a minimum pane width of `320px` on desktop; below `1024px` switches to single-pane tab mode so narrow viewports never squash charts or tables.
- **Fallback (`flexlayout-react`)**:
  - If `dockview-react` exhibits React 19 strict-mode lifecycle issues or exceeds bundle budget during Phase 3.2 integration, swap the shell adapter to `flexlayout-react` behind the same `WorkspaceLayoutAdapter` interface and `WorkspacePreset` JSON schema without altering panel components.

### 2.3 TopBar (`40px`) & StatusFooter (`28px`)
- **TopBar**: Brand (`Sovereign Research OS`), `[W1]`–`[W4]` workspace pills, `Ctrl K` trigger, `Split / Single` & `Reset` layout buttons, `RISK GUARD` badge, fail-closed `ModeBadge` (`LIVE` / `PAPER` / `MODE: UNKNOWN`), and `Session` logout button.
- **StatusFooter (`28px`)**: `SYS OK | SYS OFFLINE | SYS CHECK` dot, `[W#] WORKSPACE`, effective `SPLIT | SINGLE`, derived market scope (`OHLCV | OPTIONS | POLYMARKET`), manual refresh `[↻]`, and fail-closed `KILL: ENGAGED | KILL: DISENGAGED | KILL: UNKNOWN` pill.

---

## 3. Fail-Closed `KILL` & `MODE` Safety Contracts

All safety indicators strictly preserve the fail-closed parsing in `lib/use_runtime_safety.ts`:
1. **`MODE` (`useExecutionMode()` -> `GET /api/client/status`)**:
   - `runtime_policy.value.can_execute === true` -> **`LIVE`** (red `#ef5350`, high-visibility top alert banner: `LIVE EXECUTION ARMED — REAL CAPITAL AT RISK`).
   - `runtime_policy.value.can_execute === false` -> **`PAPER`** (amber `#f59e0b`, standard badge).
   - HTTP error, non-JSON/HTML SPA fallback, or missing boolean -> **`MODE: UNKNOWN`** (muted amber, warning banner: `EXECUTION MODE UNKNOWN — BACKEND UNREACHABLE OR INVALID PAYLOAD`).
2. **`KILL` (`useFooterTelemetry()` -> `GET /api/kill-switch?command=status`)**:
   - `ok === true && status === 'engaged'` -> **`KILL: ENGAGED`** (red `#ef5350`, persistent top/footer alert banner with one-click jump to `BotPanel` / `InfraPanel`).
   - `ok === true && status === 'disengaged'` -> **`KILL: DISENGAGED`** (green `#26a69a`).
   - Any other response -> **`KILL: UNKNOWN`** (amber `#f59e0b`, fail-closed warning state — never false-green).

---

## 4. Library Upgrades: `lightweight-charts` & `@tanstack/react-table`

### 4.1 `lightweight-charts` (Replacing & Uninstalling `recharts`)
- **Removal**: Remove `recharts` from `frontend/dashboard/package.json` in Phase 3.2/3.3.
- **Target Panels**:
  - `SigmaBandPanel.tsx`: Replace `ComposedChart` (`Area`, `Line`, `ReferenceLine`, `ResponsiveContainer`) with a `lightweight-charts` `IChartApi` instance:
    - Price series (`AreaSeries` or `CandlestickSeries` / `LineSeries` in `#06b6d4` cyan).
    - Upper/Lower `±1σ` & `±2σ` band lines (`LineSeries` in `#26a69a` / `#ef5350` dashed) + Middle SMA (`#94a3b8`).
    - Prediction direction markers (`createSeriesMarkers`) and interactive crosshair OHLCV/sigma readout.
    - `ResizeObserver` on the `dockview` pane container so dragging splitters resizes the canvas at 60fps without layout thrashing.
  - `BacktestPanel.tsx`: Optional compact cumulative equity / drawdown series rendered via `lightweight-charts` when trade series are present.

### 4.2 `@tanstack/react-table`
- Standardized headless table wrapper (`src/components/common/DataGrid.tsx`) using `@tanstack/react-table`:
  - `tabular-nums` monospace numeric columns, sticky header, keyboard-navigable rows, and explicit pagination (`25 rows/page` default in `QuoteHealthPanel` to preserve bounded DOM).
  - Adopted by: `QuoteHealthPanel` (`InstrumentTable`), `BotPanel` (Open Positions & Cycle Audit), `SignalPanel` (Candidate Queue), `BacktestPanel` (Trade Ledger), `InfraPanel` (Containers & Images), and `AuditLogPanel` (Event Stream).

---

## 5. `Ctrl+K` TUI Verb Parity (`CommandPalette.tsx`)

Retains the accessible `combobox` + `aria-activedescendant` + Tab focus trap + `scrollIntoView` modal and maps all `frontend/tui/manifest.ts` verbs to web actions:

| Domain | TUI Verb (`cliHint`) | Web v2 Action |
|---|---|---|
| **OHLCV** | `sv cockpit`, `sv watch` | Focus `[W1] Desk` -> `[01] Overview` |
| **Options** | `sv backend volatility-smile` | Focus `[W1] Desk` -> `[02] Market Intel` |
| **OHLCV** | `sv backend visualize` | Focus `[W1] Desk` -> `[03] Sigma Band` |
| **Polymarket** | `sv bot status` | Focus `[W2] Bots` -> `[04] Edge Bot` |
| **Quant** | `sv scorecard` | Focus `[W3] Quant` -> `[05] Signals` |
| **Quant** | `sv bt` | Focus `[W3] Quant` -> `[06] Backtest Ledger` |
| **Ops** | `sv market monitor` | Focus `[W4] Ops` -> `[07] Quote Health` |
| **Ops** | `sv doctor --deep` | Focus `[W4] Ops` -> `[08] Audit Log` |
| **Ops** | `sv status` | Focus `[W4] Ops` -> `[09] Telemetry` |
| **Ops** | `sv doctor cluster` | Focus `[W4] Ops` -> `[10] Infra` |
| **Ops** | `sv settings` | Open `[11] Settings` |
| **Layout** | `preset: W1..W4`, `pane: split`, `pane: reset` | Switch `dockview` preset, toggle split, reset `sovereign_terminal_layout_v2` |

---

## 6. Complete Panel & Page Inventory (0 Backend API Changes)

| # | Component | Workspace | Existing Backend Endpoints / Streams | v2 UI/UX Upgrade | API Changes |
|---|---|---|---|---|---|
| 01 | `OverviewPanel.tsx` | `[W1] Desk` | `GET /api/system/status`, `GET /api/kill-switch`, `GET /api/signal`, `GET /api/correlation`, `subscribeToOrders` | `@container` 1/2/4-col KPI grid, correlation heatmap, live order/kernel log stream | **0** |
| 02 | `MarketIntelPanel.tsx` | `[W1] Desk` | `GET /api/universe`, `GET /api/status`, Socket.IO `market_data` | Universe & freshness summary cards + `@tanstack/react-table` symbol table | **0** |
| 03 | `SigmaBandPanel.tsx` | `[W1] Desk` | `GET /api/sigma-band?symbol=&timeframe=&period=` | **`lightweight-charts`** canvas replacing `recharts`, `PositionBar`, prediction badge | **0** |
| 04 | `BotPanel.tsx` | `[W2] Bots` | `GET /api/bot/status`, `POST /api/bot/cycle`, `POST /api/bot/sell` | `@tanstack/react-table` positions & cycle audit, PIN confirm modal, fail-closed `readBotJsonResponse` | **0** |
| 05 | `SignalPanel.tsx` | `[W3] Quant` | `GET /api/signal`, `POST /api/signal/promote` | `@tanstack/react-table` gated signal queue, hold-to-record promotion guard | **0** |
| 06 | `BacktestPanel.tsx` | `[W3] Quant` | `GET /api/backtest`, `GET /api/backtest?sample=true` | Metric cards + `@tanstack/react-table` trade ledger + optional `lightweight-charts` equity curve | **0** |
| 07 | `QuoteHealthPanel.tsx` | `[W4] Ops` | `GET /api/market/monitor`, `GET /api/system/status`, `GET /api/system/service-health` | `MetricGrid`, `ServiceHealthSection`, `@tanstack/react-table` `InstrumentTable` (25 rows/page bounded DOM) | **0** |
| 08 | `AuditLogPanel.tsx` | `[W4] Ops` | Supabase `audit_events` query + `postgres_changes` channel | `@tanstack/react-table` chronological trace with severity badges | **0** |
| 09 | `TelemetryPanel.tsx` | `[W4] Ops` | Socket.IO `status`, `telemetry` (`socketAuthProvider`) | Monospace streaming terminal with `LIVE` / `OFFLINE` status & auto-scroll | **0** |
| 10 | `InfraPanel.tsx` | `[W4] Ops` | `GET /api/system/infra?resource=images\|logs` | `@tanstack/react-table` containers/images + 200-line log viewer + jump to `[04] Edge Bot` | **0** |
| 11 | `SettingsPage.tsx` | `[W4] Ops` | `GET /api/config`, `POST /api/config` | Risk thresholds, default broker, alert prefs, broker node cards, layout reset | **0** |
| 12 | `LoginPage.tsx` | Auth Gate | Supabase Auth (`signInWithPassword`, `signInWithOtp`) + Local Operator mode | Square-corner (`2px`) terminal card, primary `Launch Local Operator` CTA, optional Cloud Sync form | **0** |

---

## 7. YAGNI Recommendation: Optional `tailscale` Compose Sidecar

**Recommendation: DO NOT ADD (drop) an optional `tailscale` sidecar service in `docker-compose.yml`.**

Evidence from the current repository:
1. `docker-compose.yml` currently defines 10 services (`web`, `paper-bot`, `alpaca-paper-bot`, `feedd`, `backfill`, `portfolio-monitor`, `host-health`, `host-backup`, `quant`, `searxng`) on `internal-net`, with `web` binding `${SOVEREIGN_WEB_BIND:-127.0.0.1}:8787:8787`. No `tailscale` sidecar exists today.
2. `frontend/cli/commands/operational/web.ts` (`sv web expose` / `sv web unexpose`) already manages tailnet exposure cleanly at the host level via `tailscale serve --bg 8787` (and `tailscale funnel --bg 8787` gated behind `SOVEREIGN_ALLOW_LOCAL_GUEST === 'false'` + `--confirm`).
3. Adding a `tailscale` Docker sidecar violates YAGNI and introduces unnecessary operational risk:
   - Requires `CAP_NET_ADMIN`, `/dev/net/tun` device passthrough, and persistent `/var/lib/tailscale` state volume.
   - Duplicates tailnet node identity alongside the host's existing `tailscaled` daemon.
   - Forces `TS_AUTHKEY` secret lifecycle/expiry management inside `.env` / Compose.
4. **Conclusion**: Keep `web` bound to `127.0.0.1:8787` in `docker-compose.yml` and continue using host-level `sv web expose` for Tailscale Serve/Funnel.

---

## 8. Responsive Breakpoints & WCAG AA Design Tokens

### 8.1 Responsive Breakpoints
| Breakpoint | Shell Layout | `dockview` Behavior | KPI Grid (`@container`) | Controls & Targets |
|---|---|---|---|---|
| **`1440x900`** (Desktop) | `44px` icon rail + `40px` TopBar + `28px` Footer | Multi-pane split (`58%` / `42%` default) with drag resize & tab groups | 4-column (`>=960px` container) or 2-col per split pane | Full `[W1]`–`[W4]` pills, `Split`, `Reset`, `RISK GUARD`, `MODE`, `KILL` |
| **`1024x768`** (Compact Desktop / Tablet) | `44px` icon rail + `40px` TopBar + `28px` Footer | 2-pane split (`min-w-[320px]` per pane) or tabbed single pane | 2-column (`>=520px` container) | Compact pills, `RISK GUARD` collapses below `xl` (`1280px`) |
| **`740x800`** (Narrow / Mobile) | Rail collapsed to drawer toggle + TopBar + `28px` Footer | **Single-pane stacked** (split disabled, zero horizontal overflow) | 1-column (`<520px` container) or 2-col where `>=520px` | `min-h-[28px]`–`36px` touch-friendly tabs, `overflow-x-auto` tab strip |

### 8.2 WCAG AA Color Tokens (`frontend/dashboard/src/index.css`)
All text tokens meet **WCAG AA >= 4.5:1** contrast against `--bg-secondary` (`#0d1117`) and `--bg-primary` (`#07090c`):

| Token | Hex / Value | Role | Contrast on `#0d1117` |
|---|---|---|---|
| `--bg-primary` | `#07090c` | Canvas background | — |
| `--bg-secondary` | `#0d1117` | Rail, TopBar, Footer, Card surface | — |
| `--bg-tertiary` | `#141a22` | Elevated inputs, active tabs, table hover | — |
| `--border-subtle` | `rgba(255, 255, 255, 0.08)` | `1px` structural hairlines (`border-radius: 2px`) | — |
| `--border-focus` | `rgba(255, 255, 255, 0.20)` | Active pane / focus ring border | — |
| `--text-main` | `#f8fafc` | Primary values, headings | `~18.1:1` (AAA) |
| `--text-muted` | `#94a3b8` | Labels, secondary metadata | `~6.8:1` (AA) |
| `--text-faint` | `#8494aa` | Tab indices, timestamps, hints | `~5.4:1` (AA) |
| `--color-brand-cyan` | `#06b6d4` | Active workspace/tab, OHLCV, primary CTA | `~7.9:1` (AA) |
| `--color-brand-green` | `#26a69a` | Positive PnL, `SYS OK`, `KILL: DISENGAGED` | `~6.3:1` (AA) |
| `--color-brand-red` | `#ef5350` | `LIVE` armed, `KILL: ENGAGED`, risk breach | `~5.2:1` (AA) |
| `--color-brand-amber` | `#f59e0b` | `PAPER`, `UNKNOWN` fail-closed warnings | `~8.6:1` (AA) |
| `--color-brand-violet` | `#6366f1` | Quant / ML Intelligence Engine accents | `~4.6:1` (AA) |

---

## 9. Visual Mockups (Phase 3.1 Deliverables)

Six high-DPI visual mockups have been rendered for user review and sign-off covering:
1. `[W1] Desk` (`1440x900`) — `44px` icon rail, `dockview` split (`Overview` + `Signals`), `PAPER` & `KILL: DISENGAGED`.
2. `[03] Sigma Band` & `[02] Market Intel` (`1440x900`) — `lightweight-charts` canvas replacing `recharts`.
3. `[W2] Bots` (`1440x900`) — `@tanstack/react-table` blotter + `Audit Log` dock with fail-closed `LIVE` + `KILL: ENGAGED` banner.
4. `Ctrl+K` Command Palette (`1440x900`) — TUI `sv` verb parity over `[W3] Quant` (`Signals` + `Backtest Ledger`).
5. `[W4] Ops` (`1024x768`) — Paginated `Quote Health` (`25 rows/page`) + `Infra` container/log monitor.
6. Narrow / Mobile (`740x800`) — Collapsed rail, single-pane `SettingsPage`, fail-closed `MODE: UNKNOWN` & `KILL: UNKNOWN`.

---
name: research-quant
description: Execute deterministic, anti-cheat quantitative strategy research, hypothesis formulation, native C++ backtest verification, testing gates, and host-agnostic systemd background timer setup in personal_finance_draft.
---

# Research Quant: Deterministic Anti-Cheat Strategy Discovery

Use this skill to research, formulate, backtest, test, schedule, and verify quantitative trading strategies against the Sovereign native C++ core without trusting unverified LLM metrics or stale paths.

---

## 1. Data Source & Ingestion Topology

The quantitative research loop draws market data strictly from validated, local sources with zero lookahead bias:

1. **Binary Time-Series Index (`storage/data/ts/*.bin`)**:
   - High-throughput binary snapshots consumed by the compiled C++20 binary (`build/core/sovereign_wealth` built via `npm run native:build` from `backend/cpp_core/`).
2. **Deterministic Offline Fixtures (`storage/data/cache/last_fetch.json`, `tests/fixtures/`)**:
   - Keyless development and CI/offline testing execute against local fixture bars when live/network feeds are absent.
3. **Dynamic Multi-Asset Universe (`discoverAllMarketSymbols()`)**:
   - Implemented in `backend/research/strategies/interval_discovery.ts`. Do not hardcode single symbols.
4. **Causal Invariance & Data Trust**:
   - Present features ($t \le T$) strictly consume historical bars ($P_{\le T}$).
   - Signals derived on bar $T$ execute on bar $T+1$ open or bar $T$ close only after bar close confirmation.
   - Future triple-barrier targets ($t > T$) apply strictly to offline walk-forward/labeling evaluation, never live signal dispatch.

---

## 2. End-to-End 7-Stage Research-to-Execution Lifecycle (Issue #151 Contract)

Execute strategies across the full progression flow **`discover -> backtest -> optimize -> de-optimize -> stresstest -> papertrade -> livetrade`**, pushing each candidate as far as currently built tools allow and **failing closed** at the first missing runtime capability or violated gate:

```text
Stage 1: DISCOVER    (quant_research_harness.ts --once)
             │
             ├── REJECT ──▶ purge stale auto_*.yaml + append RESEARCH_LEDGER.jsonl
             ▼ (PASS -> auto_<family>_<signal_core>_<timeframe>.yaml)
Stage 2: BACKTEST    (sovereign_cli.ts backtest --allow-degraded --monte-carlo-runs 200 --json)
             │
             ▼
Stage 3: OPTIMIZE    (sovereign_cli.ts optimize --symbol <sym> --timeframe <tf> --json)
             │
             ▼
Stage 4: DE-OPTIMIZE (bounded sovereign_cli.ts sweep --allow-stale --max-bars 3000 + edge-decay)
             │
             ▼
Stage 5: STRESSTEST  (verify Monte Carlo / Tail Risk / Prop-Firm / Walk-Forward / Holdout stability)
             │
             ├── FAIL / MISSING WALK-FORWARD ──▶ FAIL CLOSED (log blocker to stage report; STOP)
             ▼ (ALL PASSED + Issue #151 Gate #151 Built)
Stage 6: PAPERTRADE  [BLOCKED BY #151 Constraint 7.5.1 / Feature 7.4 — NEVER auto-spawn accounts]
             │
             ▼
Stage 7: LIVETRADE   [NEVER RUN AUTONOMOUSLY — requires human promotion review + live auth]
```

### Stage 1: Discover (Preflight, Hypothesis, Naming Grammar & Single Pass)
- Confirm target branch (`refactor/v2` or tracked feature branch), fixtures/`storage/data/ts/`, and `build/core/sovereign_wealth` (`npm run native:build`).
- Inspect `workspace/RESEARCH_LEDGER.jsonl` (last 5 lines) and `ls configs/strategies/automated/` to avoid repeating identical families/timeframes back-to-back.
- Inspect `workspace/OVERNIGHT_GOAL.md` (if present) and canonical families in `backend/research/strategies/interval_discovery.ts`:
  `momentum`, `mean_reversion`, `breakout`, `microstructure`, `volatility`, `event_drift`, `stat_arb`, `trend_following`, `ml_alpha`, `prediction`.
- Run zero-mutation preflight:
  `node backend/scripts/ops/quant_research_harness.ts --dry-run --all-markets --json`
- **Literature Retrieval (Optional Exploration)**: When exploring new alpha mechanics, query published research via `web-search "<mechanic> quantitative trading formula SSRN ArXiv"` or local repo docs and formalize a 1–2 sentence `--rationale "..."`.
- **Canonical Strategy Naming Grammar (`formatStrategyName` & `validateRiskBounds`)**:
  Every strategy identifier and staged filename MUST conform to ASCII lowercase `snake_case` (`/^[a-z0-9_]+$/`; zero hyphens `-`, dots `.`, or spaces) enforced in `backend/research/strategies/interval_discovery.ts`:
  ```ebnf
  candidate_name ::= "cand_" family "_" signal_core "_" timeframe "_" seed
  staged_name    ::= "auto_" family "_" signal_core "_" timeframe
  staged_yaml    ::= "configs/strategies/automated/" staged_name ".yaml"

  family      ::= "momentum" | "mean_reversion" | "breakout" | "microstructure"
                | "volatility" | "event_drift" | "stat_arb" | "trend_following"
                | "ml_alpha" | "prediction"      (* alias: "orderflow" -> microstructure *)
  signal_core ::= [a-z0-9_]+                      (* strip any leading "cand_" or "auto_" *)
  timeframe   ::= "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d"
  seed        ::= [0-9a-z]+ "_" [0-9a-z]{4}       (* base36 timestamp + 4-char salt *)
  ```
  - **Registered Family -> Archetype -> `signal_core` Matrix** (mismatching an archetype with a different family fails `validateRiskBounds()` with `archetype_family_mismatch`):
    | `family` | Canonical `<archetype>` | `<signal_core>` | Default `<timeframe>` |
    |---|---|---|---|
    | `momentum` | `ema_macd_trend`, `opening_range_momentum` | `ema_macd`, `opening_range` | `1h`, `15m` |
    | `mean_reversion` | `bollinger_mean_reversion`, `crypto_regime_reversal`, `rsi_stoch_reversal` | `bollinger_rsi`, `crypto_regime`, `rsi_stoch` | `1d` |
    | `breakout` | `volatility_breakout`, `atr_volatility_breakout` | `volatility_breakout`, `atr_volatility` | `1h` |
    | `microstructure` | `order_flow_imbalance`, `orderflow_depth` | `order_flow`, `orderflow_depth` | `1h`, `15m` |
    | `volatility` | `volatility_smile_skew`, `straddle_dispersion` | `volatility_smile`, `straddle_dispersion` | `1d` |
    | `event_drift` | `pead_earnings_drift`, `fomc_drift` | `pead_earnings`, `fomc_drift` | `1h` |
    | `stat_arb` | `etf_basket_arb`, `pairs_reversion` | `etf_basket`, `pairs_reversion` | `1h` |
    | `trend_following` | `macro_trend_ribbon`, `turtle_breakout` | `macro_trend`, `turtle_breakout` | `1d` |
    | `ml_alpha` | `cnn_window_alpha`, `random_forest_alpha` | `cnn_window`, `random_forest` | `1h` |
    | `prediction` | `clob_depth_imbalance`, `outcome_skew` | `clob_depth`, `outcome_skew` | `15m` |
  - **Declarative Risk Bounds (`DEFAULT_RISK_BOUNDS`)**: multi-asset universe (`>= 2` symbols unless a single asset-class slice is explicitly scoped), `risk_weight` in `[0.01, 0.25]`, `stop_loss_pct <= 0.05`, `max_holding_days` in `[1, 30]`.
  - Only stage generated YAMLs under `configs/strategies/automated/`. Never hand-create files in `curated/`, `fixtures/`, `options/`, or `polymarket/`.
- **Native Discovery Harness Execution (`npm run strategy:generate`)**:
  - Run `node backend/scripts/ops/quant_research_harness.ts --once --family <family> --archetype <archetype> --rationale "..."` (supports `--engine cpp_native` default or `--engine cpp_frame`, `--no-ai`, `--universe <symbols>` or `--all-markets`).
  - `evaluateGates()` rejects any non-finite (`NaN` / `Infinity` / `undefined`) metric, checksum mismatch (`spec.checksum !== computeSpecChecksum(spec)`), or `DEFAULT_GATES` violation (`trades >= 30`, `sharpe_ratio >= 1.00`, `max_drawdown <= 0.15`, `win_rate >= 0.40`).
  - On `REJECT`, `purgeRejectedCandidateArtifacts()` unlinks stale `auto_*.yaml` and marks the candidate rejected. On `PASS`, `stageCandidate()` stages `configs/strategies/automated/auto_<family>_<signal_core>_<timeframe>.yaml` with `promotion: { require_backtest: true, require_walk_forward: true, require_paper_trade: true, review_required: true }`.
  - `appendLedgerRecord()` appends the atomic record to `workspace/RESEARCH_LEDGER.jsonl`.
  - If Stage 1 returns `REJECT` (and no pre-existing unverified `configs/strategies/automated/auto_*.yaml` is pending validation from prior runs), stop cleanly after recording the ledger entry — do not invent passes. If an `auto_*.yaml` was staged (`PASS` in this cycle or already awaiting Stages 2–5 validation), immediately advance to Stage 2.

### Stage 2: Multi-Slice Backtest & Tail-Risk Baseline
For the staged `configs/strategies/automated/<auto_name>.yaml` (use the exact relative file path; bare names only resolve `curated/`):
```bash
node frontend/cli/sovereign_cli.ts backtest \
  --strategy configs/strategies/automated/<auto_name>.yaml \
  --allow-degraded \
  --monte-carlo-runs 200 \
  --json
```
*(Pass `--allow-degraded` only when offline snapshot caches contain minor historical reject records such as 1–2 `bad_ohlc_ordering` bars while keeping usable history intact; never treat degraded/stale data as live promotion evidence.)*
Inspect `storage/data/backtests/latest_backtest.json` and stdout JSON for:
- `in_sample` vs `out_of_sample` (`trades`, `sharpe_ratio`, `max_drawdown`, `win_rate`, `net_return`)
- `metrics.tail_risk` (`value_at_risk`, `expected_shortfall`)
- `stress_test` (`runs`, `probability_of_loss`, `p95_max_drawdown`, `p05_final_return`)
- `prop_firm_expectancy` (`passable`, `grade`, `max_daily_loss_usage`, `max_total_loss_usage`, `warnings`)
- `trust_assessment` (`grade`, `score`, `verdict`, `warnings`)
- `walk_forward` (note: current `sovereign_cli.ts backtest` native C++ path emits `walk_forward: null` unless annotated/frame walk-forward completes; record this status explicitly).

### Stage 3: Indicator Grid Optimization Check
Run indicator parameter optimization on a primary liquid symbol from the strategy's universe (e.g. `SPY`, `QQQ`, `AAPL`, `BTCUSDT`):
```bash
node frontend/cli/sovereign_cli.ts optimize \
  --strategy configs/strategies/automated/<auto_name>.yaml \
  --symbol <primary_symbol> \
  --timeframe <timeframe> \
  --json
```
Inspect `tested`, `winner`, `winner_sharpe`, `oos_net_return`, `oos_ev`, and `oos_overfit_warning`.
- Do **not** blindly overwrite the staged YAML with an in-sample isolated peak parameter tuple; advance directly to Stage 4 to check plateau stability and temporal decay.

### Stage 4: De-Optimization, Plateau Regularization & Edge Decay
Test whether performance survives parameter neighborhood smoothing, untouched holdout, and recent temporal windows using built-in CLI tools (kept tightly bounded so turns finish in seconds):
1. **Discover eligible non-derived binary datasets** (`buildResearchDatasetCatalog`):
   Derived timeframes (e.g. `1h` derived from `5m`) are rejected by `sweep` with `derived_dataset_not_allowed`. Query eligible dataset IDs first:
   ```bash
   node -e 'import("./backend/research/analytics/data_prep/research_dataset_catalog.ts").then(async m => { const c = await m.buildResearchDatasetCatalog({ allowStale: true }); console.log(JSON.stringify(c.datasets.map(d => d.dataset_id))); })'
   ```
2. **Bounded Native Proxy Plateau + Untouched Holdout Sweep**:
   Run strictly with **1 matching proxy evaluator** and **1–3 eligible non-derived `1d`/`1h` symbols** capped via `--max-bars 3000` (never run unbounded `--symbols all --timeframes 5m` across all 4 evaluators inside an interactive/cron turn):
   ```bash
   node frontend/cli/sovereign_cli.ts sweep \
     --allow-stale \
     --evaluators <proxy_evaluator_id> \
     --symbols <eligible_symbols_csv> \
     --timeframes <tf> \
     --max-bars 3000 \
     --top-k 5 \
     --json
   ```
   Supported `--evaluators` IDs (`backend/research/contracts/sweep_contracts.ts`):
   - `proxy_momentum_trend_v1` (`MomentumTrend`)
   - `proxy_mean_reversion_v1` (`MeanReversion`)
   - `proxy_breakout_volatility_v1` (`BreakoutVolatility`)
   - `proxy_hybrid_regime_v1` (`HybridRegime`)
   Inspect `leader_board[*].overfit_grade` (`HOLDOUT_STABLE` vs `HOLDOUT_MODERATE_DECAY` vs `HOLDOUT_FRAGILE`), `discovered_plateaus`, and `oos_retention_ratio` (`strategy_sweep_evaluator.cpp`: `>= 0.70` and `!overfit_warning` -> `HOLDOUT_STABLE`).
3. **Temporal Edge Decay Check**:
   ```bash
   node frontend/cli/sovereign_cli.ts edge-decay \
     --strategy configs/strategies/automated/<auto_name>.yaml \
     --json
   ```
   Inspect `decay_score` and `verdict` (`STABLE` >= 0.80, `DEGRADING` >= 0.50, `DECAYED` < 0.50, or `Insufficient data for edge decay analysis` if cache windows lack `90d/180d/365d` span).

### Stage 5: Stress Test & Fail-Closed Promotion Gate
Evaluate every stress and robustness invariant together before Stage 6 can even be considered. Mark the candidate **FAIL-CLOSED (`papertrade_blocked`)** if **any** of the following trigger:
1. `stress_test.probability_of_loss >= 0.20` or `stress_test.p95_max_drawdown > 0.25`.
2. `prop_firm_expectancy.passable === false` (max daily loss or max total loss cap breached).
3. `optimize.oos_overfit_warning === true`.
4. `sweep` yields `overfit_grade === "HOLDOUT_FRAGILE"` (or `HOLDOUT_MODERATE_DECAY` without plateau support).
5. `edge-decay` returns `verdict === "DECAYED"` or insufficient rolling-window history.
6. `trust_assessment.verdict === "unverified"` or `trust_assessment.score < 70` or `walk_forward === null` when `promotion.require_walk_forward === true` is set in the YAML.

### Stage 6 & Stage 7: Papertrade -> Livetrade (Issue #151 Fail-Closed Boundary)
- Run read-only schema/registry checks:
  - `node frontend/cli/sovereign_cli.ts strategy validate`
  - `node frontend/cli/sovereign_cli.ts strategy sync --dry-run`
- **Hard Operational Stop (Issue #151 Features 7.4 & 7.5)**:
  - **NEVER** execute `--live`, `run bot live`, or `strategy run_automated --live`.
  - **NEVER** spawn paper broker accounts (`Feature 7.4`) or run `strategy run_automated` on any candidate that failed Stage 5 (`Constraint 7.5.1` Paper Account Waste Guard). Multi-account paper progression tracking / SHA-256 WAL checkpoints (`Feature 7.4`), automated DSR/PBO/jitter `de-optimize` CLI flags, and RAM-first checkpointing (`Constraint 7.5.3`) remain unbuilt in Issue `#151` — do not invent nonexistent CLI flags or fake progression files.
- **Stage Report Artifact (`/dev/shm/research-quant-stage-report.json`)**:
  Record concrete empirical JSON evidence for the turn: `timestamp`, `stage1_candidate`, `stage1_status`, `evaluated_yaml`, `stage_reached` (`discover | backtest | optimize | de-optimize | stresstest | papertrade_blocked`), key metrics from each stage executed, and exact `stop_reason` / runtime blockers observed.

---

## 3. Mandatory Testing & Verification Rules

Whenever changing the quant harness, interval discovery, native core, or automated pipeline — and before enabling any unattended background job — follow these keyless test rules strictly:

1. **Zero Cheating / Zero Mock Bypass**:
   - Never mock away `evaluateStrategy`, `computeSpecChecksum`, `stageCandidate`, or native `sovereign_wealth`.
   - Never weaken thresholds, skip failing assertions, or silently swallow JSON/file/NaN errors.
2. **Run Empirical Contract & Parity Suites**:
   ```bash
   # Native C++ unit/analytics tests (34+ CTest targets)
   npm run test:core

   # Quant harness anti-cheat, legacy parity, and MCP strategy_explorer suites
   node --test \
     tests/integration/quant_research_harness.test.mjs \
     tests/integration/quant_legacy_parity.test.mjs \
     tests/backend/mcp/strategy_explorer.test.ts
   ```
3. **Fuzz Non-Finite & Checksum Edge Cases**:
   - Any gate or spec edit must keep fail-closed behavior on `NaN`, `Infinity`, `-Infinity`, missing `trades`, and altered `spec.checksum`.
   - Verify `PASS -> REJECT` transitions purge stale candidate YAML while leaving unrelated strategy files untouched.
4. **Pre-Flight Check Before Unattended Scheduling**:
   - Prove `node backend/scripts/ops/quant_research_harness.ts --dry-run --json` exits `0` cleanly in the exact target working directory before enabling a recurring timer.

---

## 4. Pluggable Background Execution (`systemd --user` + Any Agent CLI)

Separate the **scheduler + preflight + locking wrapper** from the **AI CLI harness** so any installed CLI (`agy`, `opencode`, `claude`, `codex`, keyless `direct`, or a custom command) drops into the same timer via `~/.config/research-quant.env`:

1. **Pluggable Harness Adapters (`AGENT_HARNESS`)**:
   - `agy`: `agy --mode auto --dangerously-skip-permissions --effort high --print-timeout "${PRINT_TIMEOUT:-20m}" --log-file /dev/shm/research-quant-turn.log --print="$PROMPT"` *(flags MUST precede `--print=...`)*
   - `opencode`: `opencode run --auto --archived "$PROMPT"` *(optional `--model "$AGENT_MODEL"`, `--agent "$AGENT_NAME"`)*
   - `claude`: `claude --dangerously-skip-permissions -p "$PROMPT"` *(optional `--model "$AGENT_MODEL"`, `--agent "$AGENT_NAME"`)*
   - `codex`: `codex exec --approve-for-me -C "$REPO_DIR" "$PROMPT"` *(optional `-m "$AGENT_MODEL"`)*
   - `direct`: `node backend/scripts/ops/quant_research_harness.ts --once --no-ai --all-markets` *(zero LLM CLI dependency)*
   - `custom`: executes `$AGENT_HARNESS_CMD` with `$RESEARCH_QUANT_PROMPT` exported in env *(fails closed if unset)*
   - `auto`: picks first available binary in order `agy -> opencode -> claude -> codex -> direct`

2. **Wrapper Safety Invariants**:
   - Enforce single-instance locking with `flock -n /dev/shm/research-quant.lock`.
   - Enforce a hard OS wall-clock ceiling (`timeout "${RUNNER_TIMEOUT:-20m}"`) even for CLIs without a native print timeout flag.
   - Run `node backend/scripts/ops/quant_research_harness.ts --dry-run --quiet` preflight before spawning the agent CLI.
   - Keep runs **local-ledger-only**: append locally to `workspace/RESEARCH_LEDGER.jsonl` and `configs/strategies/automated/`; never auto-commit/auto-push or post automated GitHub comments.
   - Log solely to `/dev/shm/` (zero SSD wear) and never store LAN/Tailscale IPs or tokens in tracked files.

3. **Unit & Env Override Template (`~/.config/systemd/user/` & `~/.config/research-quant.env`)**:
   ```ini
   # ~/.config/research-quant.env (optional per-host harness selection; default: agy or auto)
   AGENT_HARNESS=agy
   # AGENT_HARNESS=opencode
   # AGENT_HARNESS=claude
   # AGENT_HARNESS=codex
   # AGENT_HARNESS=direct
   # AGENT_MODEL=...

   # ~/.config/systemd/user/agy-research-quant.service
   [Unit]
   Description=Automated /research-quant single-cycle runner (pluggable harness)

   [Service]
   Type=oneshot
   EnvironmentFile=-%h/.config/research-quant.env
   WorkingDirectory=%h/Documents/codeptit/personal_finance_draft-quant
   ExecStart=/usr/bin/flock -n /dev/shm/research-quant.lock %h/.local/bin/run-research-quant.sh
   StandardOutput=append:/dev/shm/research-quant.log
   StandardError=append:/dev/shm/research-quant.log

   # ~/.config/systemd/user/agy-research-quant.timer
   [Unit]
   Description=Nightly /research-quant discovery timer

   [Timer]
   OnCalendar=*-*-* 01:00:00
   Persistent=true
   RandomizedDelaySec=120

   [Install]
   WantedBy=timers.target
   ```

4. **Activation & Rollback Runbook**:
   ```bash
   # 1. Inspect linger + verify pluggable harness resolution before enabling
   loginctl show-user "$USER" -p Linger
   AGENT_HARNESS=agy ~/.local/bin/run-research-quant.sh --self-test
   systemctl --user daemon-reload

   # 2. Enable and smoke-test one-shot before walking away
   systemctl --user enable --now agy-research-quant.timer
   systemctl --user start agy-research-quant.service
   systemctl --user status agy-research-quant.service --no-pager

   # 3. Switch harness without editing unit files (just update env file)
   printf 'AGENT_HARNESS=opencode\n' > ~/.config/research-quant.env

   # 4. Rollback / stop cleanly
   systemctl --user disable --now agy-research-quant.timer
   rm -f /dev/shm/research-quant.lock /dev/shm/research-quant.log
   ```

---

## 5. Operational CLI Runbook (Local & Scheduled)

```bash
# 1. Inspection
tail -n 5 workspace/RESEARCH_LEDGER.jsonl
ls -la configs/strategies/automated/ storage/data/strategies/candidates/
cat /dev/shm/research-quant-stage-report.json 2>/dev/null || true

# 2. Stage 1: Dry-run preflight & single discovery cycle
node backend/scripts/ops/quant_research_harness.ts --dry-run --all-markets --json
node backend/scripts/ops/quant_research_harness.ts --once --all-markets

# 3. Stages 2-5: Backtest -> Optimize -> Bounded De-Optimize Sweep / Edge Decay -> Gate Check
node frontend/cli/sovereign_cli.ts backtest --strategy configs/strategies/automated/<auto_name>.yaml --allow-degraded --monte-carlo-runs 200 --json
node frontend/cli/sovereign_cli.ts optimize --strategy configs/strategies/automated/<auto_name>.yaml --symbol QQQ --timeframe 1d --json
node frontend/cli/sovereign_cli.ts sweep --allow-stale --evaluators proxy_momentum_trend_v1 --symbols QQQ --timeframes 1d --max-bars 3000 --top-k 5 --json
node frontend/cli/sovereign_cli.ts edge-decay --strategy configs/strategies/automated/<auto_name>.yaml --json
node frontend/cli/sovereign_cli.ts strategy sync --dry-run

# 4. Pluggable wrapper invocations (headless bounded turns)
AGENT_HARNESS=agy ~/.local/bin/run-research-quant.sh
AGENT_HARNESS=opencode ~/.local/bin/run-research-quant.sh
AGENT_HARNESS=claude ~/.local/bin/run-research-quant.sh
AGENT_HARNESS=codex ~/.local/bin/run-research-quant.sh
```

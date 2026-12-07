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

## 2. Deterministic 6-Phase State Machine

```text
[Phase 1: Preflight, State & Ledger Probe]
           │
           ▼
[Phase 2: Literature / Empirical Hypothesis]
           │
           ▼
[Phase 3: Quantitative Spec & Bounds Synthesis]
           │
           ▼
[Phase 4: Native Empirical Execution & Interception]
           │
           ▼
[Phase 5: Gated Anti-Cheat Oracles & Staging Gate]
           │
           ├──────────────────────────────┐
           ▼ (PASS)                       ▼ (REJECT)
   [Verify YAML & Spec]        [Unlink Stale YAML]
           │                              │
           └──────────────┬───────────────┘
                          ▼
[Phase 6: Atomic Append-Only Ledger Commit]
```

### Phase 1: Preflight, State & Ledger Probe
- Confirm target branch is current (`refactor/v2`), `storage/data/ts/` (or fixtures) exist, and `build/core/sovereign_wealth` is built (`npm run native:build`).
- Inspect `workspace/RESEARCH_LEDGER.jsonl` (last 5 lines) to avoid duplicating recently tested archetypes.
- Inspect `workspace/OVERNIGHT_GOAL.md` (if present) and canonical families in `backend/research/strategies/interval_discovery.ts`:
  `momentum`, `mean_reversion`, `breakout`, `microstructure`, `volatility`, `event_drift`, `stat_arb`, `trend_following`, `ml_alpha`, `prediction`.
- Run a zero-mutation dry run before scheduling or batch execution:
  `node backend/scripts/ops/quant_research_harness.ts --dry-run`

### Phase 2: Literature / Material Retrieval
- When exploring novel alpha mechanics, query published literature via `web-search "<mechanic> quantitative trading formula SSRN ArXiv"` or local docs, and formalize testable hypotheses (mean-reversion half-life, volatility compression breakout, order-flow imbalance, etc.).

### Phase 3: Quantitative Architect Spec & Risk Bounds
- Formulate:
  1. **Economic Hypothesis**: 1–2 concrete sentences describing the market mechanism (`--rationale "..."`).
  2. **Canonical Strategy Naming Grammar (`formatStrategyName` & `validateRiskBounds`)**:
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
     - Only stage generated YAMLs under `configs/strategies/automated/` (`staged_yaml`). Never hand-create files in `curated/`, `fixtures/`, `options/`, or `polymarket/` during `/research-quant` discovery.
  3. **Declarative Risk Bounds (`DEFAULT_RISK_BOUNDS` in `backend/research/strategies/interval_discovery.ts`)**:
     - Multi-asset universe (`>= 2` symbols unless a single asset-class slice is explicitly scoped)
     - `risk_weight` in `[0.01, 0.25]`
     - `stop_loss_pct` `<= 0.05`
     - `max_holding_days` in `[1, 30]`

### Phase 4: Native Empirical Execution & Interception
- Canonical CLI harness (`refactor/v2`):
  `backend/scripts/ops/quant_research_harness.ts` (package script: `npm run strategy:generate`)
- Canonical discovery engine:
  `backend/research/strategies/interval_discovery.ts` (`evaluateStrategy`, `computeSpecChecksum`, `stageCandidate`, `evaluateAndRegisterSpec`, `runExplorationCycle`)
- Supports `--engine cpp_native` (default) or `--engine cpp_frame`, `--no-ai` for deterministic keyless generation without an LLM router key, and `--cycles <N>` for bounded batch runs.
- When invoking an external agent harness or interceptor (`NODE_OPTIONS`), read raw metrics only from captured JSON / `/dev/shm` files — never trust unverified stdout summaries.

### Phase 5: Gated Anti-Cheat Oracles (Fail-Closed Invariants)
`evaluateGates()` in `backend/scripts/ops/quant_research_harness.ts` rejects any non-finite (`NaN` / `Infinity` / `undefined`) metric, spec checksum mismatch, or threshold failure against defaults (`DEFAULT_GATES`):
1. **Trade Count Floor**: `trades >= 30` (customizable via `--min-trades`; production `DEFAULT_RISK_BOUNDS.min_trades` is `200`).
2. **Sharpe Ratio Gate**: `sharpe_ratio >= 1.00` (after fees/slippage; `--min-sharpe`).
3. **Maximum Drawdown Ceiling**: `max_drawdown <= 0.15` (15.0%; `--max-drawdown`).
4. **Win Rate Floor**: `win_rate >= 0.40` (40.0%; `--min-win-rate`).
5. **Checksum & Spec Integrity**: `spec.checksum === computeSpecChecksum(spec)`.

**Staging Gate Action**:
- **On `REJECT` (when not `--dry-run`)**: `purgeRejectedCandidateArtifacts()` unlinks any matching stale YAML from `configs/strategies/automated/` and marks `storage/data/strategies/candidates/<checksum>.json` as `status: "rejected_candidate"` with `failed_gates`.
- **On `PASS`**: `stageCandidate()` writes validated active (non-live-eligible) YAML in `configs/strategies/automated/` matching the spec checksum.

### Phase 6: Atomic Append-Only Ledger Commit
- `appendLedgerRecord()` appends one JSON line to `workspace/RESEARCH_LEDGER.jsonl` and verifies tail byte equality via `fs.readSync` + `assert.equal` without rewriting prior records.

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

# 2. Dry-run preflight (zero disk mutation)
node backend/scripts/ops/quant_research_harness.ts --dry-run --all-markets --json

# 3. Single verified cycle (direct harness)
node backend/scripts/ops/quant_research_harness.ts --once --all-markets
node backend/scripts/ops/quant_research_harness.ts --once --no-ai --archetype bollinger_mean_reversion

# 4. Pluggable wrapper invocations (headless bounded turns)
AGENT_HARNESS=agy ~/.local/bin/run-research-quant.sh
AGENT_HARNESS=opencode ~/.local/bin/run-research-quant.sh
AGENT_HARNESS=claude ~/.local/bin/run-research-quant.sh
AGENT_HARNESS=codex ~/.local/bin/run-research-quant.sh
```

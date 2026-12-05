# Use-case / feature / constraint index

This is a current-checkout source map, not a product roadmap or readiness
certificate. One tree organizes workflows; stable IDs identify individual
constraints. Evidence links are indexed after the tree. `SUPPORTED` means a
source entrypoint and implementation are present, not end-to-end qualification;
`PARTIAL` means a bounded path exists with dependencies or gates outstanding;
`HELD` means do not treat as ready to operate; `PLANNED` means no active user
entrypoint was found in the checked dispatcher/registry, not proof no orphan code
exists. Route registration and accepted HTTP methods are separate facts.

Entrypoint convention: `./sv ...` is a supported launcher in this checkout; it
executes Node 24's TypeScript entrypoint directly. HTTP paths are listed with
`GET` as the conventional read invocation, not as a route-level allowlist: the
app dispatches registered paths without a general method table. Where handlers
explicitly require `POST`, that guard is stated. Examples that mutate data are
marked and use only dry-run or inspection mode where available.

```text
Personal-finance user workflows
├── UC-01 Inspect local data and system state [PARTIAL]
│   ├── F-01.1 Validate a local snapshot [SUPPORTED]
│   │   ├── C-01.1.1 Entry: ./sv validate --input tests/fixtures/data/ingestion_contract_snapshot.json --output /tmp/finance-quality.json --json
│   │   ├── C-01.1.2 Read the selected input and write the quality report; the output path is a write.
│   │   └── C-01.1.3 Validation does not establish freshness, provider provenance, or suitability for financial decisions.
│   ├── F-01.2 Calculate indicators [SUPPORTED; native build required]
│   │   ├── C-01.2.1 Entry: ./sv ema 3 1 2 3 4 5; expect a JSON array from the local native executable.
│   │   ├── C-01.2.2 TypeScript rejects malformed native output; native executable resolves from builds/native or FINANCE_NATIVE_PATH.
│   │   └── C-01.2.3 This local calculation does not fetch data or imply backtest/trading qualification.
│   ├── F-01.3 Inspect health, data, universe, indicators, cache, quotes and account status [PARTIAL]
│   │   ├── C-01.3.1 Entrypoints: GET /health, /api/status, /api/data/summary, /api/universe, /api/indicators, /api/cache/list, /api/quotes/status, /api/database/status and /api/auth/status.
│   │   ├── C-01.3.2 The HTTP server defaults to 127.0.0.1:8787; actual host, authorization and returned data depend on configuration and app middleware.
│   │   └── C-01.3.3 A registered status route is not proof its backing service, data source, database, or credentials are operational.
│   └── F-01.4 Inspect portfolio, run and cluster state [PARTIAL]
│       ├── C-01.4.1 Entrypoints: native `builds/native/sovereign_wealth portfolio`; GET /api/backend/portfolio, /api/run/status, /api/cluster/status, /api/system/status, /api/system/service-health, /api/system/infra, /api/bot/status.
│       └── C-01.4.2 These projections may depend on local runtime files, caches and services; they do not prove live broker connectivity or deployment health.
├── UC-02 Acquire and maintain market data [PARTIAL; external provider and local-write effects]
│   ├── F-02.1 Plan/execute configured mass backfill [PARTIAL]
│   │   ├── C-02.1.1 Safe planning example: ./sv mass-backfill --dry-run --timeframes 1d --days 30 --concurrency 1.
│   │   ├── C-02.1.2 Without --dry-run the command can fetch provider data and write caches/indexes; inspect the plan before execution.
│   │   └── C-02.1.3 Partial errors or successful exit do not establish complete or fresh history.
│   ├── F-02.2 Plan/execute deep crypto or equity backfill [PARTIAL]
│   │   ├── C-02.2.1 Safe planning example: ./sv crypto-deep-backfill --dry-run --days 30 --symbol BTCUSDT; equity command is equity-deep-backfill.
│   │   ├── C-02.2.2 Execution can call providers and write local history; source rejects unsuitable short windows for deep fetch.
│   │   └── C-02.2.3 Provider retention, credentials, completeness and currentness are not proven by planning or argument validation.
│   ├── F-02.3 Derive coarser intraday bars [PARTIAL]
│   │   ├── C-02.3.1 Safe planning example: ./sv intraday-rollup --dry-run --timeframes 15m --family equities --symbols AAPL.
│   │   ├── C-02.3.2 Targets must be non-empty timeframes coarser than 5m; without dry-run, local rollup data is written.
│   │   └── C-02.3.3 Output cannot be more complete than eligible base bars.
│   └── F-02.4 Run recurring backfill daemon [PARTIAL; lifecycle not qualified]
│       ├── C-02.4.1 Active entries are `./sv backfill-daemon --once` (runs ingestion) and `./sv stop-backfill-daemon` (stops process); neither is run as a documentation probe.
│       ├── C-02.4.2 Daemon mode persists as a process and may fetch/write; options include interval, family/symbol selection and concurrency.
│       └── C-02.4.3 CLI wiring does not establish supervision, restart recovery, safe scheduling or production lifecycle.
├── UC-03 Research markets and strategies [PARTIAL]
│   ├── F-03.1 Produce cached scorecard [PARTIAL]
│   │   ├── C-03.1.1 Cache-diagnostic example: ./sv scorecard --no-backfill --envelope --json.
│   │   ├── C-03.1.2 Normal CLI mode may refresh data; --no-backfill avoids that refresh and should be interpreted as cache diagnostics only.
│   │   ├── C-03.1.3 JSON envelope is selected by --envelope; --json controls machine-readable output.
│   │   └── C-03.1.4 HTTP entry: app dispatcher passes the incoming method to this handler, which has no method branch; normal read is GET /api/scorecard. Middleware authorization still applies.
│   ├── F-03.2 Compute bias [PARTIAL]
│   │   ├── C-03.2.1 Cache-only example: ./sv bias --symbol AAPL --json --no-backfill.
│   │   ├── C-03.2.2 Without --no-backfill this command may initiate refresh; computation and refresh are distinct effects.
│   │   └── C-03.2.3 HTTP entry: app dispatcher passes the incoming method to this handler, which has no method branch; normal read is GET /api/bias. Numeric/provider/optional ONNX runtime qualification is not implied.
│   ├── F-03.3 Build combined research [PARTIAL]
│   │   ├── C-03.3.1 Cached example: ./sv combined --asset-id equity:US:AAPL --json.
│   │   ├── C-03.3.2 Requires usable configured/cache inputs; result is analysis and does not authorize an order.
│   │   └── C-03.3.3 HTTP entry: app dispatcher passes the incoming method to this handler, which has no method branch; normal read is GET /api/combined-analysis.
│   ├── F-03.4 Inspect signals, analytics and market monitor [PARTIAL]
│   │   ├── C-03.4.1 Read example: `curl -i http://127.0.0.1:8787/api/signal`; other paths: GET /api/analytics, /api/correlation, /api/market/monitor and /api/sigma-band.
│   │   ├── C-03.4.2 These endpoints expose calculations/summaries; no order submission is implied.
│   │   └── C-03.4.3 Availability and meaning depend on cached inputs, query validation and implementation-specific errors.
│   ├── F-03.5 Inspect strategy catalog [PARTIAL]
│   │   ├── C-03.5.1 Safe read example: `curl -i http://127.0.0.1:8787/api/strategies`; handler projects configured strategy files/metadata.
│   │   └── C-03.5.2 Catalog visibility does not establish that each strategy is runnable, profitable, or eligible for execution.
│   ├── F-03.6 Inspect latest backtest summary [PARTIAL]
│   │   ├── C-03.6.1 Safe read example: `curl -i http://127.0.0.1:8787/api/backtest`; returns latest report/stats snapshot and directs users to native CLI for authoritative results.
│   │   └── C-03.6.2 This is a summary projection, not backtest execution or proof the snapshot is current.
│   └── F-03.7 Run backtests and optimization [PARTIAL; whole app workflow held]
│       ├── C-03.7.1 Native help entry: `./builds/native/sovereign_wealth --help`; dispatcher exposes backtest, sweep, optimize and mass-bt; use subcommand help/source for exact arguments.
│       ├── C-03.7.2 The target contract assigns numerical simulation to C++; dispatcher presence does not prove complete migration/caller contracts, and a TypeScript fallback is not an equivalent engine.
│       ├── C-03.7.3 README says full application orchestration remains pending; offline backtesting requires the local native binary and suitable local inputs.
│       └── C-03.7.4 Preserve the documented failing accounting assertion; it is a known contract conflict, not a green aggregate or permission to change expected semantics.
├── UC-04 Configure and operate service [PARTIAL]
│   ├── F-04.1 Read or change configuration [PARTIAL]
│   │   ├── C-04.1.1 Safe read example: `curl -i http://127.0.0.1:8787/api/config`; handler also branches on POST for updates.
│   │   ├── C-04.1.2 App middleware and route logic both affect authorization; inspect exact fields/guards before changing configuration.
│   │   └── C-04.1.3 Default loopback binding is the safe default; widening exposure is a separate security decision.
│   ├── F-04.2 Reauthenticate a session [PARTIAL]
│   │   ├── C-04.2.1 Identity transition: POST /api/auth/session/reauth; app approves a pending session decision on this method and handler returns it. Not a generic probe.
│   │   └── C-04.2.2 Route presence does not prove full authentication lifecycle, expiry, logout, or external identity-provider readiness.
│   └── F-04.3 Inspect public summary surfaces [PARTIAL]
│       ├── C-04.3.1 Read examples: `curl -i http://127.0.0.1:8787/api/public/market-summary` and `curl -i http://127.0.0.1:8787/api/public/research-summary`; handlers read published artifacts.
│       └── C-04.3.2 Public route registration is not a deployment or external exposure claim; returned summaries may be stale or unavailable.
├── UC-05 Control paper/live execution [HELD; do not invoke as a routine example]
│   ├── F-05.1 Promote signal or combined analysis [HELD]
│   │   ├── C-05.1.1 Explicit mutation methods: POST /api/signal/promote and POST /api/combined-analysis/promote; no runnable mutation example is provided.
│   │   ├── C-05.1.2 Route-specific principal, capability, PIN or state guards apply; do not assume one universal credential requirement.
│   │   └── C-05.1.3 No promotion route was called or qualified here; test denial is not proof of safe execution or broker reconciliation.
│   ├── F-05.2 Trigger order execution or liquidation [HELD]
│   │   ├── C-05.2.1 Explicit mutation methods: POST /api/bot/cycle and POST /api/bot/sell; no runnable mutation example is provided.
│   │   ├── C-05.2.2 Handlers require POST and have route-specific controls; live/paper effect depends on configuration and downstream service behavior.
│   │   └── C-05.2.3 No live trading, deployment, provider or order operation is authorized by this map.
│   ├── F-05.3 Run combined paper cycle [HELD]
│   │   ├── C-05.3.1 Explicit mutation method: POST /api/combined-analysis/paper-cycle; handler rejects non-POST; no runnable mutation example is provided.
│   │   └── C-05.3.2 Route existence does not prove paper ledger correctness, idempotency or safety.
│   └── F-05.4 Engage/disengage kill switch [HELD; safety critical]
│       ├── C-05.4.1 Safe inspection: `curl -i http://127.0.0.1:8787/api/kill-switch`; mutations require POST and command selection in query/body, so no mutation example is provided.
│       ├── C-05.4.2 PIN verification is conditional on configured SOVEREIGN_TRADE_PIN; do not assume it is always enabled or always required.
│       └── C-05.4.3 This documentation did not engage/disengage the switch; effectiveness and downstream enforcement remain unqualified.
├── UC-06 Build and verify checkout [SUPPORTED command surface; result not rerun]
│   ├── F-06.1 Build native and TypeScript components [SUPPORTED]
│   │   ├── C-06.1.1 Entry: `make build`; native outputs are under builds/native.
│   │   └── C-06.1.2 Native targets include finance-indicators and sovereign_wealth; build presence is not runtime or provider qualification.
│   └── F-06.2 Run tests/typecheck [AVAILABLE; aggregate guarded]
│       ├── C-06.2.1 Entries: `npm run typecheck`, `ctest --test-dir builds/native --output-on-failure`, `npm run test:ts`, `make test`.
│       ├── C-06.2.2 Repository instruction forbids aggregate while public-artifact tests may delete checkout data unless storage is isolated first.
│       └── C-06.2.3 Dated 2026-11-30 handoff is historical evidence, not a current run; it records 42/43 CTest pass with the preserved accounting failure.
└── UC-07 Missing or unqualified user workflows [PLANNED / NOT ESTABLISHED]
    ├── F-07.1 Full dashboard/TUI, hosted product and complete account lifecycle [PLANNED]
    │   └── C-07.1.1 README identifies dashboard, TUI, API/MCP and recurring services as migration work; no complete user workflow is claimed here.
    ├── F-07.2 Trained model inference [NOT ESTABLISHED]
    │   └── C-07.2.1 README describes a deterministic CNN baseline, not trained inference; optional ONNX source presence is not qualification.
    └── F-07.3 Production deployment, scheduling and safe multi-host operation [NOT ESTABLISHED]
        └── C-07.3.1 No deployment, host, soak, capacity, live trading or recovery evidence was collected for this document.
```

## Evidence index

IDs are the tree's numbered constraints; links identify the source boundary used.
For unqualified paths, source existence is not a claim of runtime success.

| Constraint IDs | Source evidence |
| --- | --- |
| C-01.1.1–C-01.1.3 | [`frontend/cli/main.ts`](../../frontend/cli/main.ts), [`backend/data/ingestion/validation/validate.ts`](../../backend/data/ingestion/validation/validate.ts) |
| C-01.2.1–C-01.2.3 | [`frontend/cli/main.ts`](../../frontend/cli/main.ts), [`backend/research/analytics/main.cpp`](../../backend/research/analytics/main.cpp), [`docs/runbooks/local-build.md`](../runbooks/local-build.md) |
| C-01.3.1–C-01.3.3, C-01.4.1–C-01.4.2 | [`backend/api/routes/index.ts`](../../backend/api/routes/index.ts), [`backend/api/app.ts`](../../backend/api/app.ts), [`backend/services/native/main.cpp`](../../backend/services/native/main.cpp) |
| C-02.1.1–C-02.1.3 | [`frontend/cli/commands/data/mass_backfill.ts`](../../frontend/cli/commands/data/mass_backfill.ts), [`backend/data/ingestion/backfill.ts`](../../backend/data/ingestion/backfill.ts) |
| C-02.2.1–C-02.2.3 | [`frontend/cli/commands/data/deep_backfill.ts`](../../frontend/cli/commands/data/deep_backfill.ts), [`frontend/cli/main.ts`](../../frontend/cli/main.ts) |
| C-02.3.1–C-02.3.3 | [`frontend/cli/commands/data/rollup.ts`](../../frontend/cli/commands/data/rollup.ts) |
| C-02.4.1–C-02.4.3 | [`frontend/cli/commands/data/backfill_daemon.ts`](../../frontend/cli/commands/data/backfill_daemon.ts), [`backend/services/backfill/backfill_daemon.ts`](../../backend/services/backfill/backfill_daemon.ts) |
| C-03.1.1–C-03.1.4 | [`frontend/cli/commands/research/scorecard_command.ts`](../../frontend/cli/commands/research/scorecard_command.ts), [`backend/api/routes/market/scorecard.ts`](../../backend/api/routes/market/scorecard.ts), [`backend/api/app.ts`](../../backend/api/app.ts) |
| C-03.2.1–C-03.2.3 | [`frontend/cli/commands/research/bias_command.ts`](../../frontend/cli/commands/research/bias_command.ts), [`backend/api/routes/market/bias_route.ts`](../../backend/api/routes/market/bias_route.ts), [`backend/research/analytics/analysis/services/bias_computation.ts`](../../backend/research/analytics/analysis/services/bias_computation.ts) |
| C-03.3.1–C-03.3.3 | [`frontend/cli/commands/research/combined.ts`](../../frontend/cli/commands/research/combined.ts), [`backend/api/routes/market/combined_analysis.ts`](../../backend/api/routes/market/combined_analysis.ts), [`backend/research/analytics/analysis/services/cached_combined_research.ts`](../../backend/research/analytics/analysis/services/cached_combined_research.ts) |
| C-03.4.1–C-03.4.3 | [`backend/api/routes/index.ts`](../../backend/api/routes/index.ts), [`backend/api/routes/market/signal.ts`](../../backend/api/routes/market/signal.ts), [`backend/api/routes/market/market_monitor.ts`](../../backend/api/routes/market/market_monitor.ts) |
| C-03.5.1–C-03.5.2 | [`backend/api/routes/index.ts`](../../backend/api/routes/index.ts), [`backend/api/routes/market/strategies.ts`](../../backend/api/routes/market/strategies.ts) |
| C-03.6.1–C-03.6.2 | [`backend/api/routes/market/backtest.ts`](../../backend/api/routes/market/backtest.ts), [`backend/api/routes/index.ts`](../../backend/api/routes/index.ts) |
| C-03.7.1–C-03.7.4 | [`backend/services/native/main.cpp`](../../backend/services/native/main.cpp), [`backend/research/backtest/`](../../backend/research/backtest/), [`README.md`](../../README.md), [`workspace/handoff/2026/11/2026-11-30.md`](../../workspace/handoff/2026/11/2026-11-30.md) |
| C-04.1.1–C-04.1.3 | [`backend/api/routes/account/config.ts`](../../backend/api/routes/account/config.ts), [`backend/api/app.ts`](../../backend/api/app.ts), [`backend/api/auth/access_policy.ts`](../../backend/api/auth/access_policy.ts) |
| C-04.2.1–C-04.2.2 | [`backend/api/routes/account/session_reauth.ts`](../../backend/api/routes/account/session_reauth.ts), [`backend/api/app.ts`](../../backend/api/app.ts) |
| C-04.3.1–C-04.3.2 | [`backend/api/routes/index.ts`](../../backend/api/routes/index.ts), [`backend/api/routes/public/`](../../backend/api/routes/public/) |
| C-05.1.1–C-05.1.3 | [`backend/api/routes/market/signal_promote.ts`](../../backend/api/routes/market/signal_promote.ts), [`backend/api/routes/market/combined_promote.ts`](../../backend/api/routes/market/combined_promote.ts) |
| C-05.2.1–C-05.2.3 | [`backend/api/routes/bot/order_execution_cycle.ts`](../../backend/api/routes/bot/order_execution_cycle.ts), [`backend/api/routes/bot/order_liquidation.ts`](../../backend/api/routes/bot/order_liquidation.ts) |
| C-05.3.1–C-05.3.2 | [`backend/api/routes/market/combined_paper_cycle.ts`](../../backend/api/routes/market/combined_paper_cycle.ts) |
| C-05.4.1–C-05.4.3 | [`backend/api/routes/system/kill_switch.ts`](../../backend/api/routes/system/kill_switch.ts), [`backend/api/auth/pin_verification.ts`](../../backend/api/auth/pin_verification.ts) |
| C-06.1.1–C-06.1.2, C-06.2.1–C-06.2.3 | [`Makefile`](../../Makefile), [`CMakeLists.txt`](../../CMakeLists.txt), [`package.json`](../../package.json), [`docs/runbooks/local-build.md`](../runbooks/local-build.md), [`workspace/handoff/2026/11/2026-11-30.md`](../../workspace/handoff/2026/11/2026-11-30.md) |
| C-07.1.1–C-07.3.1 | [`README.md`](../../README.md), [`backend/research/analytics/ML_models/`](../../backend/research/analytics/ML_models/) |

## Scope of inspection

The tree follows one actor/workflow index, with feature nodes and individually
numbered constraints. Entrypoints were traced through `frontend/cli/main.ts`,
`./sv`, `backend/api/routes/index.ts`, the app request dispatcher, selected route
guards and native command dispatch. HTTP methods are stated only for app-default
read routes or handlers whose method branch was inspected; mutation methods are
called out separately. This is source evidence, not a current test result.

No provider, HTTP endpoint, database mutation, daemon, host service, native
binary, aggregate test or trading action was executed. Current test/typecheck
status, credentials, provider freshness, route-wide auth correctness, deployment,
capacity and trade safety remain unknown. The worktree contained unrelated staged,
unstaged and untracked edits; this document is the only file changed for this
request.

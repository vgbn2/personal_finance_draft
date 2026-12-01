---
id: atlas.topology.system.repository-ownership-map
kind: topology
title: Repository capability ownership and placement map
status: current
owners:
  source:
    - path: tools/agent/quant_research_harness.js
      symbol: main
    - path: shared/lib/strategy/interval_discovery.js
      symbol: evaluateStrategy
    - path: shared/lib/market/ts_index_storage.js
      symbol: writeTsIndex
    - path: backend/cpp_core/src/main.cpp
      symbol: main
    - path: backend/execution/src/index.ts
      symbol: ExecutionGateway
    - path: backend/api/app.js
      symbol: handleApi
    - path: backend/mcp_server/index.ts
      symbol: main
    - path: frontend/cli-tui/sovereign_cli.js
      symbol: main
    - path: frontend/dashboard/src/main.tsx
      symbol: createRoot
    - path: infra/docker/docker-compose.yml
      symbol: services
  tests:
    - tests/scripts/strategy/interval_discovery_contract.test.js
    - tests/scripts/integration/engine/factorial_seam_pipeline.test.js
    - tests/scripts/integration/mcp_server_contract.test.js
    - tests/scripts/architecture/cli/core/structure_contract.test.js
    - tests/scripts/architecture/cli/core/documentation_contract.test.js
  docs:
    - docs/architecture/ownership-driven-debloat.md
    - docs/engineering/architecture/01_ARCHITECTURE_AND_CODEBASE.md
review_triggers:
  - top-level-capability-owner-change
  - entrypoint-or-deployment-change
  - cross-layer-persistence-change
last_verified:
  revision: 64c64b004c42bdfd957455a50fa07865d396c797
  method: manual-source-and-caller-review
---

# Repository capability ownership and placement map

## Entrypoints

Primary entrypoints are the CLI (`frontend/cli-tui/sovereign_cli.js`), API (`backend/api/app.js`), MCP stdio process (`backend/mcp_server/index.ts`), dashboard (`frontend/dashboard/src/main.tsx`), Compose services (`infra/docker/docker-compose.yml`), research commands and generator (`package.json`, `tools/agent/`), and native executable (`backend/cpp_core/src/main.cpp`). Exact evidence and bounded callers are in the capability table below.

## Ownership Flow

```text
CLI / API / MCP / dashboard / Compose
  -> transport or orchestration owner
  -> shared strategy, market, risk, or execution domain
  -> Node/native bridge or provider adapter
  -> file-backed state, binary storage, or external boundary
```

No row authorizes a move; placement follows the responsibility and side effects listed in the map.

## Dependency Direction

Presentation and transport call shared domain owners; MCP and API subprocess services call the CLI/native adapters; Node storage controls process invocation and persistence publication while C++ owns native compute. Broker adapters sit below execution policy. Compose and CI select/package these owners but are not domain owners.

## State, I/O, And Side Effects

The capability table identifies relevant ledger/configuration writes, provider calls, subprocesses, locks, timers, binary storage, and generated output. Only source-visible side effects were reviewed; transactional recovery, deployed process state, and full caller closure were not qualified.

## Generated Artifacts, Adapters, And Shims

Dashboard `dist` and build outputs are generated, not source owners. MCP/API subprocess bridges, validation re-exports, broker adapters, and CLI routing are integration surfaces. Root and infra Compose manifests and separate research entrypoints have distinct observed consumers; they are not presumed duplicates.

## Failure Domains And Recovery Ownership

Source-level ownership is assigned by responsibility. Provider, operator configuration, deployment, external consumers, and crash-recovery behavior are separate boundaries. Where these were not directly traced, the row states unresolved coverage rather than inferring successful recovery.

## Evidence collection

This is manual source/config review only. No tests, builds, runtime probes, provider/broker calls, deployments, CI workflows, or host checks were executed. Run the documentation audit and structural gates after recording this Atlas page; their results validate repository documentation/structure contracts, not runtime behavior.

## Scope and evidence boundary

This is a manually source-read map for issue #97, not a claim of exhaustive symbol inventory. Paths and line numbers below refer to the source snapshot identified in frontmatter. Callers list direct entrypoints and representative consumers traced in the bounded review; absence from a search does not prove absence of dynamic or external consumers. Tests are named as contracts only; this review did not execute tests, provider requests, daemons, trading actions, or deployment commands. No runtime correctness, cleanliness grade, DCS, or production-readiness claim follows from this map.

The reviewed source snapshot is `origin/main` at `64c64b004c42bdfd957455a50fa07865d396c797`; citations and classifications below were rechecked against that current base. The isolated working tree contains this documentation-only change. The only prior-slice finding retained is the `tools/dev/quant_backtest_probes.cjs` test-placement candidate, described below.

## Capability ownership map

| Cluster and priority | Entrypoint → current owner | Callers / dependencies | State, side effects, outputs | Candidate placement / classification | Tests and limits |
|---|---|---|---|---|---|
| Research generation, gates, registration (P1) | `infra/docker/docker-compose.yml:511` starts `tools/agent/quant_research_harness.js --once`; `package.json:30` separately exposes `strategy:generate` for `tools/agent/strategy_interval_generator.js`. The harness spawns the generator (`quant_research_harness.js:157-214`); the generator imports `shared/lib/strategy/interval_discovery.js` (`strategy_interval_generator.js:6-22`). Evaluation owner is `evaluateStrategy` (`interval_discovery.js:785-825`), using `shared/lib/strategy/backtest.js:1104+` and `shared/lib/runtime/backend_bridge.js:149+` to reach native computation. | Compose, package command, README direct invocation (`README.md:389`), `tools/agent/run_research_flow.sh:36-37`; MCP `backend/mcp_server/tools/strategy_explorer.ts:4` independently calls the separate auto-explorer owner. | Harness reads ledger and overnight goal (`quant_research_harness.js:135-157`), creates child preload/capture in `/dev/shm`, spawns with timeout, inspects generated YAML, applies metric/checksum gates, removes newly created YAML on rejection, records ledger unless dry-run (`:157-319,328-420`). Generator may use AI then deterministic fallback, validates risk, evaluates, and stages candidate JSON/YAML (`strategy_interval_generator.js:127-201,294+`). Separate explorer has state read/write, candidate data acquisition, evaluation/registration, and interval loop (`tools/strategies/auto_strategy_explorer.js:16-89,201-365,370-412`). | Keep pure strategy specification, evaluation, and backtest domain in `shared/lib/strategy`; keep the harness in `tools/agent` as a cross-layer research coordinator while its filesystem staging, capture, cleanup, ledger, and Compose lifecycle responsibilities remain coupled. Do not merge the separate explorer absent parity evidence. Candidate: reconcile distinct acceptance thresholds and registration paths before any ownership move; no target owner justifies relocating the harness wholesale. | `tests/scripts/strategy/interval_discovery_contract.test.js`, `tests/scripts/strategy/strategy_explorer_workflow.test.js`, `tests/scripts/architecture/cli/core/compose_environment_contract.test.js`. Source-read only; no research cycle, provider, or registration run. |
| Market ingestion, provenance, storage and indicators (P1) | CLI entry in `frontend/cli-tui/sovereign_cli.js` dispatches data commands (entry dispatch `:50-70,135-140`); `backend/scripts/data_ops/ingest_market_data.js:3-7` is compatibility entry to `backend/scripts/data_ops/ingest_market_data/index.js:14-22`. Coordinator exports ingestion; validation exports re-export storage (`shared/lib/market/validation.js:737-762`); canonical binary writer/reader is `shared/lib/market/ts_index_storage.js:318-514,516-724`; segments separately owned by `append_only_segments.js`. | CLI data commands, `tools/data_ops/backfill_20_years.js`, backfill daemon through CLI, rollup and research/ML readers; C++ `BinaryTsReader` serves snapshot/backtest consumers (`backend/cpp_core/src/data/binary_ts_reader.cpp:269-277`). Provider mesh/adapters supply source data. | Ingestion reads configuration and prior records; fetches/validates/deduplicates/merges, then writes macro/cache/family JSON and binary/segment outputs. Storage uses per-series locks and native merger subprocess where available, with JS fallback. Indicator calculations live in `shared/lib/market/indicators.js`; rollup writes derived time series. Multiple output publications are not proven one transaction; recovery and complete consumer enumeration remain open. | Shared market modules own reusable provenance, validation, storage, and indicator behavior. CLI/backend scripts own acquisition orchestration and operator UX; retain compatibility re-export pending all consumers. C++ owns native binary algorithms, not Node lock/publish lifecycle. No move approved. | `tests/scripts/integration/data/ingestion_quarantine.test.js`, `tests/scripts/integration/engine/factorial_seam_pipeline.test.js`, `tests/scripts/data/cache/append_only_segments.test.js`, `tests/scripts/integration/go_parity_sovt.test.js`. Exact runtime/provider/recovery parity not exercised. |
| Native compute and Node/native bridge (P1) | `backend/cpp_core/src/main.cpp:1696-1795` dispatches CLI subcommands; CMake defines `sovereign_wealth` (`backend/cpp_core/CMakeLists.txt:191-193`). Node bridge is `shared/lib/runtime/backend_bridge.js`; strategy/backtest and TS storage invoke it. Binary merge implementation is `backend/cpp_core/src/data/binary_ts_merger.cpp:194-312`; native reader is `binary_ts_reader.cpp:157-277`. | Observed callers include strategy evaluation/backtest, TS merge, API/CLI tools, research sweep, and native data consumers: `backend/cpp_core/src/data/data_snapshot.cpp:261-269`, `backend/cpp_core/src/backtest/grid_optimizer.cpp:139-151`, and `backend/cpp_core/src/backtest/global_sweep_optimizer.cpp:113-125`. `shared/lib/strategy/backtest.js:1104+` invokes native backtest and retains JS/frame fallbacks. | Native executable reads files/arguments, computes results or merges to a temporary output; Node owns argument construction, locks, fallback selection, and publication. The native reader loads canonical `.bin` files; its direct awareness of Node append-only segment manifests was not established in this bounded read. | C++ algorithms/data structures belong in `backend/cpp_core`; process bridge belongs in shared runtime; policy and report projection stay with strategy/API/CLI owners. Native vs fallback equivalence and segment materialization are explicit parity boundaries, not evidence for moving code. | `backend/cpp_core` CTests; `tests/scripts/integration/go_parity_sovt.test.js`, `tests/scripts/strategy/strategy_backtest_contract.test.js`, `tests/scripts/safety/degraded_fallback.test.js`. No build or test execution in this audit. |
| Broker gateways, execution safety and attribution (P1) | CLI trade handling and API bot order routes reach `backend/execution/src/index.ts` `ExecutionGateway` through the CLI/gateway boundary (`frontend/cli-tui/commands/trade/trade.js:356-418`, `backend/api/server/routes/bot/order_execution_cycle.js:1-31`, `backend/api/server/services/cli_executor.js:476-486`, `backend/execution/src/index.ts:388-420`). Broker adapters are under `backend/execution/src/adapters/`. `shared/lib/runtime/sub_positions_ledger.js` owns sub-position persistence; Polymarket paper state has dedicated `backend/execution/src/polymarket/paper.ts:38-67` / `paper_ledger.ts:76-100` owners. | CLI trade command/router, API order routes, bot cycle/runtime, MCP trade tool (`backend/mcp_server/tools/trade.ts:6-43`), broker adapters, ledger callers. | Gateway builds risk context (`index.ts:156-204`), pretrade C++ checks via `RiskEngineBridge`, dispatches adapter orders and reconciles receipts/state; adapters communicate with broker/provider; ledger is file-backed and locked. Paper ledger appends/replays events separately. Credentials/config and live authorization are distinct inputs; this map does not claim live safety or deployed behavior. | Execution lifecycle, provider adapters, and position attribution remain separate canonical owners. Keep risk math in native/shared risk owner; keep transport/CLI presentation out of ledger. No move based on naming similarity. | `tests/scripts/integration/trading/gateway_risk_context.test.js`, `tests/scripts/integration/mt5/`, `tests/scripts/integration/polymarket/`. No broker calls/order submissions. |
| API, CLI, authentication and terminal UI (P1) | `backend/api/app.js` owns HTTP server/request routing (`:23-40,354-405,484-499`) and imports `backend/api/server/routes`; `frontend/cli-tui/sovereign_cli.js` owns CLI command dispatch (`:38-140,174+`); TUI renderer/Ink dashboard is CLI-owned. | Dashboard uses `frontend/dashboard/src/lib/api.ts:8-57` route constants and socket auth; API command services invoke backend binary or CLI subprocess (`backend/api/server/services/cli_executor_cache.js:104-189`). Auth service resolves principal and route capabilities. | API app owns HTTP/socket lifecycle, security headers, request bodies, auth, route invocation, and a startup interval (`app.js:74`). CLI owns flags, command selection, output; dashboard panels poll or connect WebSocket. These adapters are intentionally different boundaries, not duplicate domain calculations. | Keep HTTP/auth in API, command UX in CLI/TUI, browser state/rendering in dashboard, shared calculations in domain modules. `runNodeCli` and subprocess isolation are adapters; no in-process substitution or cross-folder move inferred. | `backend/api/tests/access_control.test.js`, `backend/api/tests/api.test.js`, `tests/scripts/tui/`, dashboard contracts. No server or browser launched. |
| Dashboard/client transport (P2) | `frontend/dashboard/src/main.tsx:1-10` mounts React root; `frontend/dashboard/src/lib/api.ts:8-57` owns endpoint/auth header construction; components under `frontend/dashboard/src/components` own UI state and polling (`MarketIntelPanel.tsx:28-74`, `QuoteHealthPanel.tsx:61-142`, `SigmaBandPanel.tsx:108-134`, `TelemetryPanel.tsx:18-48`). | REST/WebSocket server in API; components use fetch/socket client; Supabase module is an explicit unconfigured local stub surface (`frontend/dashboard/src/lib/supabase.ts:20-28`). | Browser performs requests, manages panel timers and socket subscriptions, renders server projections; built `dist` is generated and served by API/static/deploy packaging. The Supabase stub’s production availability/consumer count is not fully mapped and remains an explicit boundary. | Keep browser API transport and UI presentation in dashboard; server route/auth and domain state remain backend owners. Do not treat generated dist as source owner or infer Supabase feature completeness. | `backend/api/tests/dashboard_contract.test.js`, dashboard source tests if registered. Build/output and browser execution not verified. |
| MCP, configuration and prediction markets (P1) | `backend/mcp_server/index.ts:91-115` registers tools, `:404-513` dispatches validated schemas, and `:518-539` handles resources; `backend/mcp_server/lib/access_control.ts:42-82` owns tool/resource capability decisions; `backend/mcp_server/lib/bridge.ts:53-141` spawns CLI. Configuration truth is under `configs/system`, `configs/trading`, `configs/strategies`. Prediction execution is in `backend/execution/src/polymarket/` and market data in shared market/provider owners. | MCP tools for backtest, research, trading, data, and Polymarket; CLI bridge; environment manifest and Compose projection; provider adapters. | Stdio MCP server validates/authorizes, translates to CLI args, supplies child environment, applies timeout/output limits and parses results. Config selects operational capabilities. Polymarket adapters distinguish read/market, paper execution, order placement and settlement; persistent paper ledger writes locally. | MCP is transport/capability adapter; it should not duplicate research or execution logic. Config owns defaults/policy schema; runtime modules consume it. Polymarket market-data, execution, and paper-ledger ownership remain distinct. No moves without tracing every tool schema and policy consumer. | `tests/scripts/integration/mcp_server_contract.test.js`, tests under `backend/mcp_server`, Polymarket integration tests. No MCP process or provider calls. |
| Infrastructure, Compose, deployment and CI/release (P1) | Root `docker-compose.yml` is local topology (`:1-35,147-165`); `infra/docker/docker-compose.yml` defines central services including strategy explorer (`:430-459`) and quant/harness (`:461-513`). `tools/operational/` contains local sync and host ops; `infra/docker/update-central-host.sh` owns central update path. `.github/workflows/` owns CI/release orchestration. | Compose command strings invoke CLI, agent harnesses and backend scripts; Dockerfiles/package manifests determine inclusion. Systemd templates call infrastructure scripts; workflows run npm/CMake/build/publish/docs gates. | Compose launches long-running daemons and healthchecks, controls mounts/env/profiles; deploy scripts mutate host/container state and may archive/publish; CI builds/tests/images/artifacts. Root and infra Compose have distinct profiles/consumers, so they are not established duplicates. | Keep environment topology in Compose, host operations in operational scripts, central updater under infra deployment, CI policy in workflow files. Any deployment script move needs packaging, systemd, workflow, bind-mount and operator-call inventory first. | `tests/scripts/architecture/cli/core/compose_environment_contract.test.js`, operational script contract tests, `.github/workflows/test.yml`, `build.yml`, `docker-publish.yml`, `deploy.yml`. No workflow, host, Docker or deployment command run. |
| Remaining tracked surfaces and special tools (P2) | `tools/mt5`, `tools/polymarket`, `tools/data_ops`, `tools/dev`, root scripts/configs/docs; native feed adapters and Go packages under backend. | CLI/API/Compose/tests/documentation references where directly located. `tools/dev/quant_backtest_probes.cjs` has one confirmed caller: `tests/repro/repro_20261109_232454_quant_integrity.sh:9-10`. | Some are operator diagnostics, research/data utilities, native adapters, or test support; specific lifecycle, consumers and filesystem/network effects vary and were not fully traced. The probe assertions cover native model differentiation, tar exclusion preservation in a temp fixture, and family routing; it reads deploy script text but does not perform deployment. | Prior verified placement candidate: test/probe responsibility is in `tools/dev` while its runner is in `tests/repro`. P2 consistency candidate only; keep in place pending dynamic/direct-operator consumer and registration/discovery review. Other tools/helpers are unresolved individually, not collectively classed as misplaced or dead. | Probe source/wrapper read; not run. Remaining tools/native feeds/Go/config consumers only partially inventoried. |

## Ranked placement assessments

1. **P1 — Research acceptance/registration contract split (mapped, not a move):** the harness gate/ledger and generator staging gate are separate policies; Compose invokes harness, while package/README invoke generator, and MCP invokes a distinct explorer. Reconcile user-visible purpose and accepted thresholds before selecting any consolidation owner. Candidate owners are shared strategy evaluation for pure domain rules and tools/agent for orchestration/state publication. No code relocation is presently justified.
2. **P1 — Data publication and reader parity boundary:** Node storage controls lock, binary/metadata/segment publication and fallback; native readers consume canonical binaries. Candidate remains to characterize segment materialization/recovery and all Node/native consumers before changing ownership. Do not infer successful transactional recovery.
3. **P1 — Deployment authorities and topology:** root Compose, infra Compose, local sync, and central updater have distinct entrypoints/policies. Keep separate until complete consumer, packaging, systemd, workflow, mount, rollback and operator-authority inventory exists.
4. **P2 — Probe/test placement:** `tools/dev/quant_backtest_probes.cjs` is assertion-bearing test support with a test/repro caller. Consider path alignment only after proving test registration and direct-use consumers; no movement recommended now.
5. **No move — API/CLI/MCP/dashboard adapters:** current placement reflects transport, authorization, process isolation, or presentation boundaries; adapters are not misplaced solely because they call another layer.

## Explicit coverage boundaries

Verified by direct source reads in this pass: initial issue lead’s harness/generator/evaluation/ledger path; representative Node storage/native merger and reader seams; one execution gateway/risk boundary; API/CLI and browser entrypoint relationships; MCP bridge and tool access boundary; Compose strategy-explorer/harness launch references; selected test references; prior probe and repro wrapper. These are source/config observations only.

Not exhaustively read: all registered API routes/panels and their state effects; every provider and strategy implementation; all tool subtrees and dynamic import/registry resolution; full test bodies for every cited contract; configuration overrides/environment projections; build/deploy/package inclusion of every candidate; complete daemon lifecycle, crash recovery, race behavior, native reader/segment parity, and external consumers. Individual rows explicitly name related boundaries. No search result is treated as proof of zero consumers. No test, build, network, broker, deployment, CI, host, paper, or live evidence was collected.

## Verification

Issue #97’s manual-source-reading boundary is preserved. This document and one Atlas manifest registration are documentation changes only; production source, behavior, tests, paths, configuration, deployment, and runtime state were not changed. Future approved relocations require exact caller/config/build/package/deployment consumer inventory, focused real-owner tests, path/import verification, and an explicit separate approval. No candidate move is approved by this map.

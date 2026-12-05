# Refactor ownership map

Scope: the approved research/readability batches, not a complete system map.
Names remain provisional until the migration naming gate.
Bias and scorecard rendering extractions are integrated and reviewed. Verification
is fixture-scoped; see the dated batch ledger for remaining qualification holds.

| Owner / symbols | Activity, callers and contract | Effects, failure and lifecycle | Verification / disposition |
| --- | --- | --- | --- |
| `backend/research/analytics/analysis/services/cached_combined_research.ts`: `buildCachedCombinedResearch` | Request-local research builder. CLI compatibility, executor and promotion caller; exact-asset envelope and rejection results preserved. | Reads config, snapshot, macro cache and technical scorecard. No provider refresh or persistence in builder. Promotion owns its separate workflow writes. No timer/lock/process. | Real temporary cache plus CLI/backend identity/parity tests; backend owner retained. Scorecard dependency still route-named. |
| `backend/api/auth/pin_verification.ts`: `hashPin`, `verifyPin` | Synchronous security primitive. CLI re-exports; cycle, liquidation and kill-switch routes consume directly. | Existing scrypt salt, string conversion, hex/plaintext compatibility and timing-safe comparison; no session, credential storage, provider, process or mutable state. Method/capability/PIN guards remain route-owned. | Actual scrypt and denied-request tests, 5/5. No trading invoked. |
| `backend/research/analytics/analysis/services/bias_computation.ts`: timeframe analysis, freshness, aggregate, cached builder | Request-local cached research computation. Client snapshot imports directly; old route module preserves compatibility. | Reads TS-index/grain metadata; CPU indicators/HMM and optional daily ONNX prediction. ML failure remains nonfatal; snapshot disables ML. No refresh, timer, writer or persistent loop. | Fresh/stale and real up/down/flat differential fixture checks. Preserve formulas and horizon contracts. Actual ONNX runtime remains unqualified. |
| `frontend/cli/commands/research/bias_command.ts`: `commandBias`, private renderer | Active command adapter. Compatibility module exports command; missing main dispatcher remains an existing gap. | Parses flags, prints, optionally invokes existing synchronous 90-second refresh process; failures remain nonfatal. Existing misplaced refresh target intentionally preserved, not silently repaired. | Numerical extraction proof is not refresh/render/runtime qualification. No provider subprocess executed. |
| `backend/api/routes/market/scorecard.ts`: scorecard build, parse and refresh | Request-local coordinator; HTTP descriptor, API executor/worker, combined builder and CLI command consumers. | Reads cached universe/bars via backend `universe_loader.ts`, applies freshness/grain/degraded gates, filters/sorts. Refresh delegates to backend `refreshMarketData` directly without calling CLI commands. Scorecard CLI rendering decoupled to `scorecard_command.ts` and `scorecard_rendering.ts`. | Actual TS-index coverage/filter/render/refresh-argument tests pass 8/8. Reverse dependency to mass_backfill eliminated. |
| `frontend/cli/commands/research/scorecard_rendering.ts`: renderers and display helpers | Pure presentation except current time/terminal-width/color defaults. Existing scorecard exports remain compatibility surface. | Returns terminal text; no cache mutation, providers, locks or processes. Type-only contracts point to scorecard, not a second calculation implementation. | Existing width/count/filter output assertions plus export identity. Numerical owner and refresh untouched. |
| `frontend/cli/commands/data/mass_backfill.ts`: `commandMassBackfill` | Active command coordinating plan, workers and report. CLI main calls it. | Config/cache reads, provider fetch through source loader, bounded queue, snapshot/TS-index/quality writes; counts failures and preserves partial results. No persistent timer; command ends after queue drains. | Whitespace-only vertical clarity with identical AST/tokens and focused real-SOVT planner/report tests. Backend mass operations live in `backend/data/ingestion/backfill.ts`. |
| `backend/data/ingestion/backfill.ts`: `candlesToSources`, `recordBackfillSummary`, `executeMassBackfill`, `refreshMarketData` | Pure historical record/metadata conversion and canonical backend data backfill service; CLI source loader retains identical re-exports. | Orchestrates universe loading, provider fetch planning, bounded queue workers, and atomic cache persistence. Invoked directly by backend scorecard refresh and CLI mass-backfill adapter. | Original/extracted AST body tokens verified; loader/backend/mass-backfill tests 19/19. Full historical loader persistence qualified under disposable sandbox. |
| `backend/data/ingestion/universe_loader.ts`: `get_Full_Universe_Symbols`, `UniverseEntry` | Canonical backend market universe loader. | Reads `configs/markets/data_sources.yaml` and history cache to assemble complete tradeable universe. Re-exported by `frontend/cli/lib/utils.ts` for backward compatibility. | Full universe isolation tests pass (deduplication, grid hierarchy, history merging). Zero reverse dependencies. |
| `backend/api/services/cli_executor.ts`: façade | Request adapters and compatibility exports; route consumers have distinct envelopes, caches and guards. | Native/Node subprocess fallback, cache and local projections are not interchangeable. Bot calls may mutate execution; safe tests cover rejection only. | Keep existing boundary for now: moving the mixed façade wholesale would conceal rather than resolve dependency contracts. |
| `backend/api/routes/index.ts`, `market/bias_route.ts` | 43 source route keys and four alias pairs; bias HTTP adapter separated from exact six-export compatibility module. | Registration imports actual descriptors, not invented handler stubs. Actual startup child denies writes/workers/subprocesses and checks health, anonymous/invalid-token rejection. App still owns import-time timer and optional snapshot watcher; lifecycle qualification is separate. | Parent focused selection 27/27; registry typing review pending. Registered does not mean every authorized handler works: bot CLI dispatch and realtime dependencies remain incomplete. |
| `backend/research/strategies/registry.ts`: source catalog inspection helpers | Strategy HTTP projection now calls backend parser/taxonomy/grade owner, not frontend strategy CLI. | Config and grade-index reads only; no strategy execution or background process. Missing registry retains source empty-list behavior. | Source/target parser differential 219 YAML files matches. Target catalog config absent; only source-defined options research row is present. No populated catalog/runtime qualification. |

### Reverse Dependency Audit (Resolved)

The historical literal scan previously recorded five runtime backend-to-frontend edges plus one type-only edge. Status:
1. **Scorecard refresh command (`mass_backfill.ts`)**: RESOLVED. `backend/data/ingestion/backfill.ts` now owns `refreshMarketData`, called directly by `backend/api/routes/market/scorecard.ts`.
2. **Backtest ANSI rendering (`ansi.ts`)**: RESOLVED. `backend/research/backtest/backtest.ts` now uses standard local ANSI definitions; zero frontend CLI imports remain in backend research backtesting.
3. **Scorecard CLI utilities & type-only import (`utils.ts`)**: RESOLVED. `get_Full_Universe_Symbols` and `UniverseEntry` moved to canonical backend owner `backend/data/ingestion/universe_loader.ts`. `frontend/cli/lib/utils.ts` re-exports them for compatibility. Local option parsers in `scorecard.ts` replace CLI flag imports.
4. **Scorecard command & renderer compatibility re-exports**: Retained as pure outward re-exports on `backend/api/routes/market/scorecard.ts` for legacy consumer compatibility; actual CLI dispatch now routes directly to `frontend/cli/commands/research/scorecard_command.ts`.
5. **Bias command compatibility re-export**: Retained on `backend/api/routes/market/bias.ts` for legacy consumer compatibility; actual CLI dispatch routes to `frontend/cli/commands/research/bias_command.ts`.

### Historical-loader qualification update — 2026-11-24

Reviewed integration: `backend/data/ingestion/backfill.ts` now owns
`loadHistoricalMarketSources` configuration/selection, sequential ingestion,
per-symbol exception isolation, session guarding and validation. CLI
`loadHistoricalSources` parses flags/window and passes a narrow per-ingest
interceptor; global console patching remains frontend-owned. Existing mass command
reaches the backend operation through that compatibility adapter. Parent sandbox
passes5 outer/12 child scenarios, focused19/19; historical envelope retains no
new errors field. Mass workers/final writes and online process boundary remain
unmoved. Older lifecycle-unmoved rows above are superseded only for this operation.

The disposable real-ingestion characterization now passes under a read-only-host,
network-isolated Bubblewrap sandbox: default selection, family/symbol/timeframe
filters, NVDA ingestion-reported failure followed by TSLA, session rejection and
actual JSON/TS-index persistence. This supersedes the older *unqualified*
persistence wording above only for those fixture scenarios, not full source
lifecycle parity or the loader's thrown-error catch.

Follow-up fixture now also reaches the thrown-error catch: an empty directory at
the disposable scoped-cache filename causes real persistence `EISDIR`; the loader
warns, restores logging and continues with TSLA. Seven child scenarios pass under
the same sandbox. No real storage implementation or assertion was bypassed.

The console wrapper is shared mutable process state, not a backend data primitive.
`source_loader.ts:109–127` captures and restores global console methods;
`mass_backfill.ts:90–119` invokes loaders concurrently. A controlled two-call
overlap leaves a stale wrapper after both finish (first finishes before second).
Sequential restoration/debug/noise-filter tests pass but cannot prove concurrency
safety. Keep presentation ownership and record the defect separately from any
behavior-preserving migration; do not silently alter it during extraction.
Reproducer: `/tmp/opencode/finance-console-overlap.mjs`; qualification invocation
is documented in `docs/runbooks/research-auth-ownership.md`.

Analogy: computation is the calculator and terminal rendering is its display.
Backfill error classification and result aggregation now reside alongside its
planner in `backend/data/ingestion/backfill.ts`; the CLI keeps identity-preserving
exports. Its command/provider/write lifecycle remains unmoved.
Moving the display wiring must not change the calculator's arithmetic; compatibility
exports keep old buttons connected until callers can safely move. The temporary
cost is retaining those exports, not maintaining two implementations.

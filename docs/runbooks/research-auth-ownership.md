# Research and PIN ownership

Cached combined-research orchestration is owned by
`backend/research/analytics/analysis/services/cached_combined_research.ts`.
The CLI combined command parses flags and prints results; its original builder
and path constants remain compatibility re-exports. API executor/promotion callers
use the backend module. The builder still consumes the existing scorecard module;
this is not proof that every research dependency is backend-only or HTTP-reachable.

Related research ownership is tracked in
`docs/engineering/function_process_map.md`. Cached bias calculation is owned by
`backend/research/analytics/analysis/services/bias_computation.ts`; its legacy
route module preserves the six exports. The snapshot consumer imports the backend
owner directly, avoiding the CLI command dependency. The existing broken refresh
target is intentionally unchanged; this extraction does not repair refresh.

Scorecard terminal rendering lives in
`frontend/cli/commands/research/scorecard_rendering.ts`; the route retains identical
renderer exports. Type-only frontend imports do not create a runtime cycle, but
the route still imports frontend utilities/renderers for its command adapter.
This moves the display, not the calculator; full dependency separation is deferred.

Mass-backfill planning, error classification and family/timeframe aggregation
are owned by `backend/data/ingestion/backfill.ts`. The CLI re-exports those same
functions and retains rendering and command execution. Error precedence remains
rename permission failure, then transport failure, then rate limit, then generic
error; a mixed message must not silently change categories during extraction.
Historical `candlesToSources` and `recordBackfillSummary` now share that backend
owner, with identical CLI re-exports and function-body token parity. The historical
loader's provider, global logging, session filtering and persistence lifecycle
have not moved; fixture parity must precede that separate integration.

PIN hashing/verification is owned by `backend/api/auth/pin_verification.ts`.
CLI authentication re-exports the same functions. Mutation routes import the
backend primitive rather than CLI prompting/session code. The scrypt salt,
32-byte output encoded as hex, string conversion, plaintext/hash compatibility
and timing-safe comparison remain unchanged. Capability and method guards are
separate and have not changed. No Supabase/account behavior is restored.

## 1. Inspection

```bash
git diff -- backend/api/auth frontend/cli/lib/auth.ts # inspect ownership-only changes
```

## 2. Action

No operator action or configuration migration is required. Do not invoke trading
routes to validate an import refactor; use the denied-request fixture tests.

## 3. Verification

```bash
node --test tests/frontend/cli/lib/auth.test.ts tests/backend/api/routes/bot/bot_routes.test.ts # actual scrypt and denied routes
node --test tests/frontend/cli/commands/research/combined_cached.test.ts tests/frontend/cli/commands/research/combined.test.ts # real cached storage and envelope contracts
bash /tmp/opencode/finance-local-verification.sh # current local source/native recipe; preserves the known accounting failure
TMPDIR=/tmp/opencode node --test tests/frontend/cli/commands/data/mass_backfill.test.ts tests/backend/data/ingestion/backfill_gap_aware.test.ts # aggregation contracts and real temporary storage
TMPDIR=/tmp/opencode SOVEREIGN_SKIP_DOTENV=1 node --test tests/backend/api/app_startup.test.ts tests/backend/api/routes/route_closure.test.ts # actual loopback denials and registry aliases
```

Expected: focused Node suites pass without skips. The local native recipe
currently fails `backtester_accounting`: its dynamic-cost oracle assumes 11bps,
but the implementation also applies default 1bp fixed slippage per side
(`backend/execution/risk_management/cost_model.hpp:13`, `cost_model.cpp:14–16`).
Neither that financial assertion nor production costs are changed by the refactor.
These checks do not qualify deployment, live trading, or complete repository
typechecking. The restored registry has a separate43-key/alias/policy check and
an actual loopback startup/anonymous-denial check; passing those does not prove
every authorized handler or realtime Socket.IO operation works. Temporary recipes are session artifacts;
the individual repository test commands remain runnable without them.

The bias HTTP descriptor now lives in `backend/api/routes/market/bias_route.ts`.
Keeping it separate preserves the exact six-export compatibility namespace in
`bias.ts`: one adapter is an HTTP doorway, the other retains the existing callers'
keys. Strategy catalog inspection is backend-owned in
`backend/research/strategies/registry.ts`, using the existing configuration parser.
Read-only differential testing matched219 source strategy YAML parser outputs.
The target's strategy configuration directory is empty and its registry file is
absent, so a successful catalog response containing only the source-defined
options research row is not evidence that actual strategies were migrated.

Historical-loader characterization must run in an OS sandbox: Node's permission
model disables the real storage `fsync` operation. Bubblewrap instead makes the
checkout read-only and disables networking while allowing disposable scratch
writes, so the actual storage implementation needs no bypass.

```bash
env -i PATH="$PATH" HOME=/tmp/opencode TMPDIR=/tmp/opencode SOVEREIGN_SKIP_DOTENV=1 \
  bwrap --ro-bind / / --dev /dev --bind /tmp/opencode /tmp/opencode \
  --unshare-net --die-with-parent -- \
  node --test tests/frontend/cli/commands/research/historical_loader_contract.test.ts
# --ro-bind protects host files; --dev supplies writable /dev/null for Git;
# --bind allows scratch writes; --unshare-net blocks egress; --die-with-parent prevents orphaning.
```

Expected:5 outer tests pass, including thirteen child scenarios using actual parser,
session guards and JSON/TS-index persistence; checkout storage SHA256 unchanged.
Only external fetch results are substituted. This characterizes target behavior,
not full source parity, prediction-market history or concurrent console safety.
The seventh scenario places an empty directory at the scratch scoped-cache file
to force real persistence `EISDIR`, requiring the loader warning and subsequent
TSLA success. No storage/durability mock is used.
Additional scenarios retain symbol-over-family precedence and configured
timeframe ordering when no timeframe is supplied, including `historyForce`.
Real mass-backfill dry-run planning must make zero provider requests; serial
execution must fetch recorded responses, report success and persist TS-index
records. Binary-only execution still produces JSON inside nested ingestion; the
flag skips only the mass command's final JSON merge/write, not all JSON writes.
The fixture preserves that current contract rather than promising binary-only
storage. Parallel console safety remains open.

## 4. Rollback

Review the assistant-owned extraction patch before reversing specific hunks.
Never reset the existing dirty/staged migration tree or delete compatibility
exports without proving all consumers.

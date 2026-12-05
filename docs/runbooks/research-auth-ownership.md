# Research and PIN Ownership Runbook

## Module Ownership (Current TypeScript Layout)

- **Combined Research & Scorecard**: `frontend/cli/commands/research/combined.ts` and `frontend/cli/commands/research/scorecard.ts` own CLI flag parsing and terminal rendering (`frontend/cli/commands/research/research_render.ts`), while `backend/research/analytics/analysis/services/combined_exact_asset.ts` and `backend/research/analytics/analysis/promotion_store.ts` own backend analysis and promotion state.
- **Market Bias**: `frontend/cli/commands/research/bias.ts` owns the CLI bias computation and exports, and `backend/api/routes/market/bias.ts` exposes the HTTP route descriptor.
- **Strategy Registry**: `backend/research/strategies/registry.ts` owns backend strategy catalog inspection.
- **Mass Backfill**: `backend/data/ingestion/backfill.ts` owns backfill planning, error classification (rename permission failure → transport failure → rate limit → generic error), and family/timeframe aggregation.
- **PIN Hashing & Verification**: `backend/api/auth/pin_verification.ts` owns scrypt hashing (32-byte hex output) and timing-safe comparison. `frontend/cli/lib/auth.ts` re-exports those primitives for CLI use, while API mutation routes import `backend/api/auth/pin_verification.ts` directly. Capability and method guards remain separate.

---

## 1. Inspection

```bash
git diff -- backend/api/auth frontend/cli/lib/auth.ts
```

---

## 2. Action

No operator action or configuration migration is required. Do not invoke live trading routes to validate an import or ownership change; use the denied-request fixture tests below.

---

## 3. Verification

```bash
# PIN scrypt verification and denied-route guards
node --test tests/frontend/cli/lib/auth.test.ts tests/backend/api/routes/bot/bot_routes.test.ts

# Combined research storage and envelope contracts
node --test tests/frontend/cli/commands/research/combined_cached.test.ts tests/frontend/cli/commands/research/combined.test.ts

# Backfill aggregation contracts
node --test tests/frontend/cli/commands/data/mass_backfill.test.ts tests/backend/data/ingestion/backfill_gap_aware.test.ts

# Loopback startup, anonymous 401 denials, and route closure
SOVEREIGN_SKIP_DOTENV=1 node --test tests/backend/api/app_startup.test.ts tests/backend/api/routes/route_closure.test.ts

# Historical loader contract (offline recorded responses)
node --test tests/frontend/cli/commands/research/historical_loader_contract.test.ts
```

---

## 4. Rollback

Review the scoped extraction diff before reverting specific hunks. Do not delete compatibility re-exports in `frontend/cli/lib/auth.ts` or `frontend/cli/commands/research/bias.ts` without verifying all consumers.

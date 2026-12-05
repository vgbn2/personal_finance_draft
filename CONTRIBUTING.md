# Contributing to Sovereign Trading Platform

Thank you for contributing. Sovereign is a local-first quantitative research and paper-first execution platform built with **Node.js (TypeScript)**, **C++20**, and **React 19**.

---

## Development Setup (Zero-Key)

No external broker or exchange API keys are required for local development or testing.

**Prerequisites:** Node.js `>=20.0.0` (Node 24+ for native TypeScript execution), CMake `3.15+`, and a C++20 compiler.

```bash
cp .env.example .env
npm ci
npm run native:build
npm run test:prepare
```

---

## Repository Layout

| Path | Ownership |
|---|---|
| `backend/cpp_core/` | C++20 analytics, indicators, risk checks, and CTest suite |
| `backend/api/` | HTTP/WebSocket API (`app.ts`) and route handlers |
| `backend/data/` | Market data ingestion, validation, and binary TS storage |
| `backend/execution/` | Paper ledger and gated broker adapters (Alpaca, Polymarket, Gate.io, MT5) |
| `backend/research/` | Indicators, strategy registry, and backtest analytics |
| `backend/mcp/` | Model Context Protocol server |
| `backend/services/` | Shared runtime services and bridges |
| `backend/scripts/` | Data ops, dev tooling, and operational scripts |
| `frontend/cli/`, `frontend/tui/` | `./sv` CLI (`frontend/cli/main.ts`) and Ink TUI |
| `frontend/dashboard/` | React 19 + Vite web dashboard |
| `configs/`, `tests/` | Environment/risk manifests and Node.js native test suites |

---

## Verification & PR Hygiene

Run the verification gates before opening a pull request:

```bash
npm run hygiene      # Structure contract, secret pattern check, and tsc --noEmit
npm run test:core    # Native C++20 build and CTest suite
npm run test:api     # Backend API contract tests
npm run test:cli     # CLI/TUI contract tests
npm test             # Integration and penetration test suite
```

### Guidelines
- **Tests**: Use Node's native test runner (`node --test`). Never weaken assertions or mock away core paths to force a pass.
- **Safety**: Keep `LIVE_TRADING=false` and `SOVEREIGN_EXECUTION_AUTHORIZED=false` by default.
- **Cleanliness**: Never commit `.env` files, credentials, `node_modules/`, build outputs (`build/`), or `storage/` runtime artifacts.
- **Docs & Code Style**: Keep changes minimal and scoped; see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) and [SECURITY.md](SECURITY.md).

# Local C++ / TypeScript Build

## 1. Inspection (read-only)

Run from the repository root.

```bash
node --version   # Requires Node 24+ (CI uses 24.19.0) for native TypeScript execution
cmake --version  # Requires CMake 3.15+ (root CMakeLists.txt sets 3.20)
c++ --version    # Requires C++20 support
```

## 2. Build

```bash
npm ci --ignore-scripts      # Install locked workspace dependencies without lifecycle hooks
npm run native:build         # Build C++20 core into build/core (Release, ONNX Runtime OFF)
npm run build                # Build frontend/dashboard into frontend/dashboard/dist
```

No `.env` or API credentials are needed. Local setup and tests run keyless against committed fixtures (`tests/fixtures/`) without making network requests.

## 3. Verification

```bash
# Structural hygiene, secret scan, and TypeScript checks
npm run hygiene
npm run typecheck:workspaces

# C++20 core + CTest suite (seeds master fixture, builds native core, runs CTest)
npm run test:core

# Dashboard lint, production build, and responsive viewport contract
npm --prefix frontend/dashboard run lint
npm --prefix frontend/dashboard run test:responsive

# Node native test suites
npm test
npm run test:cli
npm run test:data
npm run test:contracts
node --test tests/scripts/config_integrity.test.js
```

## 4. Rollback / Clean

There is no installed service, timer, or persistent runtime state to roll back from a local build.

```bash
npm run clean  # Removes build/, dist/, backend/cpp_core/build/, and frontend/dashboard/dist/
```

Do not reset or restore the repository wholesale when reverting a scoped change; inspect `git status` and `git diff` first to preserve unrelated worktree modifications.

# Local C++ / TypeScript build

## 1. Inspection (read-only)

Run from the `personal_finance` root.

```bash
node --version # Requires Node 24+ for native TypeScript execution
cmake --version # Requires CMake 3.15+
c++ --version # Requires C++20 support
```

## 2. Build

```bash
npm ci --ignore-scripts # Install locked development tools without lifecycle hooks
make build # Native executable in builds/native; TypeScript/source maps in builds/ts
```

No `.env` or API credentials are needed. Build setup only installs development
dependencies; execution and tests make no network requests.

## 3. Verification

```bash
make test # C++ kernels via CTest; TypeScript CLI tests via Node; strict typecheck
npm start -- ema 3 1 2 3 4 5 # -- forwards arguments; expect [null,null,2,3,4]
```

Native failure must produce a nonzero exit and stderr, not an empty successful
result. `FINANCE_NATIVE_PATH` overrides the default native executable path;
`BUILD_DIR` overrides the Make native build directory. TypeScript emission stays
under `builds/ts`; tests receive the chosen native path explicitly. For an external
native build, set `FINANCE_NATIVE_PATH` when invoking the CLI yourself.

CTest executable compilation explicitly undefines `NDEBUG`, including for Release
builds, so assert-based checks remain active. Recorded-data tests use the target's
committed fixtures and real snapshot loader; no draft checkout is needed at runtime.

Current migration caveat: `backtester_accounting` is deliberately still failing
at the user's request, with an incorrect new dynamic-cost expectation recorded in
`../../workspace/migration/migration-wave-3.md`. It remains in normal discovery. A nonzero full CTest exit
must be reported, not suppressed or converted into a green build. All other wave-3
tests passed in Debug, Release and a fresh build without optional OpenMP.

## 4. Rollback / stop

There is no installed service, timer or persistent runtime state to roll back.
Stop the foreground command with Ctrl-C; build artifacts are temporary. Review
the issue's scoped patch before removing batch-owned additions. Do not reset or
restore the repository wholesale: it contains unrelated user edits/deletions.

## Summary

Describe the problem, the change, and why this scope is necessary.

## Related Issues

<!-- Link relevant issues: Closes #123, Fixes #456, Relates to #789 -->
- Closes #
- Relates to #

## Affected Areas

- [ ] C++ core / analytics / backtesting
- [ ] CLI / TUI
- [ ] Private API / dashboard (`frontend/dashboard`)
- [ ] Gateway / execution / runtime policy
- [ ] Auth / credentials / provider integration
- [ ] Configuration / strategy policy
- [ ] Infrastructure / GitHub Actions / deployment
- [ ] Canonical runbooks (`docs/runbooks/`)

## Mandatory Pre-Merge Parity Gates

Every PR MUST satisfy all applicable gates before merge:

- [ ] **Branch Target Rule**: Feature/fix PRs target `refactor/v2`. Promotion to `main` (`refactor/v2 -> main`) occurs ONLY via a single qualified release PR.
- [ ] **Side-by-Side `origin/main` Baseline Diff**: Refactored modules were diffed side-by-side against `origin/main` (`git show origin/main:<path>`) with zero unintended behavioral regressions or dropped guards.
- [ ] **Compose & Environment-Manifest Parity**: Changes affecting services, env vars, or profiles preserve parity across `docker-compose.yml` and `configs/system/environment_manifest.json` (`npm run test:deploy`, `node --test tests/backend/services/runtime/environment_manifest.test.ts`).
- [ ] **Strict `docs/` Allowlist Compliance**: `docs/` contains ONLY the 4 canonical runbooks (`container-runtime.md`, `local-build.md`, `release-promotion.md`, `research-auth-ownership.md`). Workspace/design notes live in `workspace/` (untracked). Verified via `node --test tests/scripts/structure_contract.test.js`.
- [ ] **CT 100 Staging Qualification Proof** *(required for `refactor/v2 -> main` release PRs)*: Qualified archive built, attested, and staged on CT 100 with verified `ct100.json` receipt before any CT 114 production promotion.

## Verification & Evidence

List commands actually run and their outcomes. State what was not run and why.

```text
command:
outcome:
evidence scope:
```

- [ ] `npm run hygiene` (`test:structure`, `test:secrets`, `typecheck`)
- [ ] `npm run typecheck:workspaces`
- [ ] `npm run test:core` (C++20 native build + CTest)
- [ ] `npm --prefix frontend/dashboard run lint && npm --prefix frontend/dashboard run test:responsive`
- [ ] Relevant `node --test` / `npm test` suites executed without weakening, skipping, or suppressing assertions.

## Safety and Operations

- [ ] This PR does not alter execution, provider access, credentials, canonical-data writes, hosts, deployment, or CI administration.
- [ ] This PR alters one of those boundaries and identifies the named Core Maintainer who reviewed it: <!-- name or handle -->
- [ ] Not applicable: explain why the changed area cannot affect those boundaries. <!-- explanation -->

A pull request does not authorize an order, provider mutation, credential use, data write, host change, deployment, or execution.

## Rollback Plan

- [ ] Git revert is clean and leaves no orphaned runtime/cache artifacts.
- [ ] Rollback command verified: `git revert -m 1 <merge_commit_sha>` (or `operator_promote.sh rollback-ct114 --confirm-ct114` for production).
- [ ] Special rollback considerations: <!-- list if any -->

## Contribution Attestation

- [ ] I have authority to submit this contribution and permit it to be used under this repository's [license](../LICENSE).

# Release promotion: CT100 mock → CT114

GitHub packages the exact commit from the designated test branch (`refactor/personal-finance-ts-debloat`) or protected `main` of `vgbn2/personal_finance_draft`. Test-branch pushes run CI; a qualified protected test-branch build may reach CT100 only. CT100 qualifies that archive and returns a receipt tied to its SHA-256, commit, and workflow attempt; CT114 may consume those same bytes only for a protected `main` run and after separate production approval. A squash or merge creates a different commit: its `main` run packages and qualifies that commit, never the test-branch archive. There is no rebuild, mutable tag, automatic version commit, or automatic live-trading enablement in this release path.

## 1. Inspection (read-only)

```bash
node --version # Requires Node 24; GitHub pins its patch version in release.yml.
git status --short # Inspect what will be excluded from the committed-source build.
node --test tests/release/*.test.mjs # Exercise receipt checks without a network or hosts.
ruby tests/release/workflow.test.rb # Parse the workflow and verify branch/environment/ordering policy.
```

The legacy version-bump, GHCR publish, and central-host readiness workflows referenced deleted build/updater paths. They are replaced by `Sovereign release promotion`; this does not publish OCI images or create GitHub version tags. Existing deployments must not treat the archive as a drop-in replacement for an old image. The workflow is intentionally blocked before staging until the owner provisions a working, authorized release path.

## 2. Configure and deploy (operator only)

1. Protect `main` and the designated test branch against unreviewed pushes and require review for workflow/scripts. In GitHub repository settings, select **exact branch names** for deployment environments: `ct100-mock` allows `main` and `refactor/personal-finance-ts-debloat`; `ct114-production` allows `main` only (no tags). Set **required independent reviewers** and **prevent self-review** for `ct114-production`; disable admin bypass. Merely naming a GitHub environment does not configure approval. If your GitHub plan cannot enforce these settings, do not enable promotion.
2. Provision **two separate, isolated, ephemeral release controllers**, not general-purpose runners on CT100 or CT114. Configure GitHub runner groups/labels `sovereign-release-ct100` and `sovereign-release-ct114`, each restricted to `.github/workflows/release.yml` in this repository: the CT100 group permits `refs/heads/main` and `refs/heads/refactor/personal-finance-ts-debloat`; the CT114 group permits only `refs/heads/main`. Do not assign any production credential or production route to the test branch, the CT100 environment, or the CT100 controller. Deny PR workflows access to both groups. If your GitHub plan cannot restrict runner access to this workflow/ref, leave controllers disabled. Grant neither controller general sudo, hypervisor access, nor arbitrary remote shell access. CT100 must have no path or credentials for CT114.
3. Install Node 24 and the appropriate out-of-repository, administrator-owned executable on each controller. The paths below are **proposed adapter entrypoints**, not pre-existing services. Use only the actual operator-approved transport after establishing what runs each CT, how to prove target identity, who owns its state, and how to restart/roll it back. The runner must not be able to replace the adapter or its configuration. Use a dedicated workload identity and least privilege. No connection endpoints or credentials are defined or transferred by this repository.
4. After both controllers and environments are verified, set repository variable `SOVEREIGN_RELEASE_CONTROLLERS_PROVISIONED=true`. Omit it to leave artifact creation enabled but block all deployment jobs. Pushes to either branch (or manual dispatch) initiate a run. Workflow concurrency is shared across both branches so CT100 is never mutated by two runs at once; GitHub may replace an older *pending* run. The CT100 adapter must also enforce a host-side lock covering authorized out-of-band staging. After CT100 succeeds, review the artifact digest, commit and staging receipt before approving the GitHub environment. Rerun **all jobs** for a new attempt; receipts are not reusable across attempts.

| Controller entrypoint | Arguments | Required checks performed by the controller and target |
| --- | --- | --- |
| `/usr/local/libexec/sovereign-ct100-release` | `ARCHIVE COMMIT DIGEST RUN.ATTEMPT` | Prove CT100 identity and hard-block live execution; require isolated mock state and no usable broker credentials; verify archive bytes after transfer and `RELEASE_COMMIT`; start candidate using non-production configuration; exercise the native executable (ABI, shared libraries), API, dashboard, and a real mock order through its isolated ledger. |
| `/usr/local/libexec/sovereign-ct114-release` | `ARCHIVE COMMIT DIGEST RUN.ATTEMPT CT100_RECEIPT` | Independently enforce production approval bound to the exact attempt, commit and digest **before writing**; verify CT100 evidence against the trusted run, prove CT114 identity, verify transferred bytes and `RELEASE_COMMIT`, preserve external state and confirm the candidate's native/API/dashboard health. Refuse stale candidates or approvals and refuse live execution. |

Adapters fail nonzero if any required input, authorization, or health check is unavailable. On success, output one JSON receipt on stdout; send non-secret diagnostics to stderr. Common fields: `schema: 1`, `commit`, `digest`, `run` (string, e.g. `19340.1`), `target` (uppercase `CT100`/`CT114`), and true booleans `native`, `api`, `dashboard`, `liveDisabled`, `stateExternal`. CT100 additionally returns `profile: "mock"`, `mockOrder: true`; CT114 returns `independentlyApproved: true`. The JSON gate validates these receipts, not the truth of assertions made by an untrusted adapter. Do not substitute a stub or allow the workflow to supply its own proof of approval.

Stage extracted programs in immutable release directories outside persistent `storage/`, workspace state, ledger/database, and service/environment configuration. The runtime resolves `storage/` relative to the app root; use a service-owned mount/link to the existing external state, never archive or replace that state. This archive is Linux x86_64 native code, not a static executable or container. Check Node version and shared-library/GLIBC compatibility by executing the candidate on **both** CTs. Do not assume their OS or ABI matches the runner. Keep state ownership/locking and the previous healthy release pointer under the host service manager and confirm flags `LIVE_TRADING=false` and `SOVEREIGN_EXECUTION_AUTHORIZED=false` in the launched service. No release job grants live-trading authority.

## 3. Verify and rehearse locally

```bash
sha=$(git rev-parse HEAD) # Builds the exact clean committed tree; dirty edits are not included.
work=$(mktemp -d) # Put work and output on a suitable scratch filesystem.
export TMPDIR="$work" SOVEREIGN_RELEASE_OFFLINE=1 SOVEREIGN_RELEASE_NPM_CACHE="$(npm config get cache)"
backend/scripts/ops/package_release.sh "$sha" "$work/a" # Requires preseeded npm cache in offline mode.
backend/scripts/ops/package_release.sh "$sha" "$work/b" # Independent build tree, same machine/toolchain.
cmp "$work/a/sovereign.tar.gz" "$work/b/sovereign.tar.gz" # Exact byte comparison.
node --test tests/release/*.test.mjs # Failed CT100/API evidence must prevent a production adapter call.
```

These are local reproducibility and receipt-gate checks, not CT qualification. Set `SOVEREIGN_RELEASE_QUALIFY=1` to also require the full C++ core CTest suite before emitting the artifact (mandatory in GitHub). No hosts or state are touched by these commands. Byte-for-byte replay is qualified only for matching toolchain and dependency inputs, not different OS builds or npm/platform artifacts.

## 4. Rollback / stop (operator only)

Reject production approval if staging fails or evidence is missing. Before deploying, the operator must have a verified rollback: atomically restore the previous immutable artifact pointer, restart the service, and re-run native/API/dashboard checks for the restored SHA/digest. On a post-switch failure, the host adapter does this and returns nonzero; keep the state mount untouched and never restore state implicitly over an active writer. If a future release has incompatible persistent migrations, it needs its own approved backup/restore procedure before rollout. Disable the repository provisioning variable and revoke controller access to stop further promotion; this does not cancel already running actions or roll back an existing host.

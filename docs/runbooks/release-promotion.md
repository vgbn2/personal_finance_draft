# Release Promotion: CT 100 Staging -> CT 114 Production (Plan B)

GitHub Actions (`release.yml`) builds a reproducible, CTest-qualified archive (`sovereign.tar.gz`) on `main`, signs it with Sigstore build provenance (`actions/attest-build-provenance`), and uploads it as a workflow artifact. The operator then pulls and verifies that exact archive on their workstation via `backend/scripts/ops/operator_promote.sh` — keeping **zero self-hosted GitHub runners** inside the homelab.

Both targets keep `.env`, `.env.services/`, `storage/`, `workspace/`, and host-owned `configs/strategies/{automated,curated}` outside immutable release directories (`CT100_RELEASES_DIR/<sha>` and `CT114_RELEASES_DIR/<sha>`), configured via `SOVEREIGN_PROMOTE_CONFIG` (default `~/.config/sovereign/promote.env`; see `configs/ops/promote.env.example`), and default `LIVE_TRADING=false` + `SOVEREIGN_EXECUTION_AUTHORIZED=false`.

## Branch-Target & Pre-Merge Gates

- **Branch Target Rule**: Feature and fix PRs target `refactor/v2`. Promotion to `main` (`refactor/v2 -> main`) happens **only** via a single qualified release PR after all `.github/PULL_REQUEST_TEMPLATE.md` parity gates pass.
- **Revert & Release Commit Guard**: `.github/workflows/release.yml` skips automatic release builds on `revert:`, `Revert "`, and `chore(release):` commits pushed to `main` (manual `workflow_dispatch` remains available when explicitly needed).
- **CT 100 Staging Proof**: Production promotion to CT 114 is blocked unless a matching CT 100 staging receipt (`ct100.json`) for the exact `(commit, digest, run)` exists and passes verification.

## Security Hardening
- Verify GitHub build provenance before staging (`gh attestation verify`, enforced by `operator_promote.sh fetch`).
- Gate production SSH access with a passphrase-protected or hardware-backed key (`ed25519-sk` or `ssh-add -t 900`) rather than an always-unlocked agent.
- `promote-ct114` fails closed if `--confirm-ct114` is omitted, archive SHA-256 differs, the CT 100 staging receipt does not match `(commit, digest, run)`, required target config is missing, or any `execution`-class key defined in `configs/system/environment_manifest.json` is non-empty in `.env.central` / `.env.services/*.env`.

## 4-Tier Operator Runbook

### 1. Inspection (read-only)
```bash
node --test tests/release/*.test.mjs              # Verify receipt & Plan B gate tests
ruby tests/release/workflow.test.rb               # Verify release.yml workflow invariants
node --test tests/scripts/structure_contract.test.js  # Verify docs/ allowlist & repo contracts
gh run list --workflow release.yml --branch main  # Check latest attested main artifact
```

### 2. Fetch & Stage on CT 100
```bash
SHA=$(git rev-parse origin/main)
OUT=/dev/shm/release-$SHA
backend/scripts/ops/operator_promote.sh fetch "$SHA" "$OUT"
DIGEST=$(awk '{print $1}' "$OUT/sovereign.tar.gz.sha256")
RUN_ID=$(gh run list --workflow release.yml --commit "$SHA" --status success --limit 1 --json databaseId --jq '.[0].databaseId').1

# Dry-run first, then qualify all 9 paper-only roles on CT 100
backend/scripts/ops/operator_promote.sh stage "$OUT/sovereign.tar.gz" "$SHA" "$DIGEST" "$RUN_ID" "$OUT/ct100.json" --dry-run
backend/scripts/ops/operator_promote.sh stage "$OUT/sovereign.tar.gz" "$SHA" "$DIGEST" "$RUN_ID" "$OUT/ct100.json"
```

### 3. Promote Qualified Archive to CT 114
```bash
# Requires explicit --confirm-ct114 + verified CT 100 receipt ($OUT/ct100.json)
backend/scripts/ops/operator_promote.sh promote-ct114 "$OUT/sovereign.tar.gz" "$SHA" "$DIGEST" "$RUN_ID" "$OUT/ct100.json" "$OUT/ct114.json" --confirm-ct114 --dry-run
backend/scripts/ops/operator_promote.sh promote-ct114 "$OUT/sovereign.tar.gz" "$SHA" "$DIGEST" "$RUN_ID" "$OUT/ct100.json" "$OUT/ct114.json" --confirm-ct114
```

### 4. Rollback CT 114
```bash
# Restores previous release pointer (or CT114_LEGACY_COMPOSE_DIR) without touching storage/ or .env
backend/scripts/ops/operator_promote.sh rollback-ct114 --confirm-ct114
```

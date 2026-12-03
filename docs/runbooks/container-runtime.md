# Container Runtime Runbook

## Architectural Mental Model

The container runtime image packages the TypeScript CLI, native C++ indicator binary (`finance-indicators`), native application core (`sovereign_wealth`), and web API routes into a minimal, non-root, read-only OCI container. Node 24 natively strips TypeScript types at load time without requiring an ahead-of-time compiler emission step. CMake builds both `finance-indicators` and `sovereign_wealth` from C++20 sources inside a multi-stage builder. Because `sovereign_wealth` links OpenMP for parallel optimization, the runtime stage installs Debian's minimal `libgomp1` package (116 kB download, 319 kB installed) to satisfy `libgomp.so.1`.

### Root Explanations
1. **What is it?** A multi-stage OCI container image (`finance-refactor:local`) providing an isolated runtime for local quantitative indicators, native analytics/optimization binaries, offline recorded-fixture research, and authenticated web API services.
2. **Why does it exist?** It verifies that the refactored repository can execute deterministic calculations and secure API route dispatches with zero host runtime dependencies other than a working Docker engine, zero host socket exposure, and no ambient host `.env` leakage.
3. **How does it work?** Stage 1 builds CMake targets `finance-indicators` and `sovereign_wealth` with C++20 Release optimizations; Stage 2 installs `libgomp1` into `node:24-bookworm-slim`, copies the native binaries into `/app/builds/native/`, symlinks them into `/usr/local/bin/`, copies application sources and manifests, drops privileges to UID 1000 (`node`), and executes the CLI entrypoint.
4. **Why now?** Prevents configuration drift and verifies that the debloated codebase functions independently of host developer tooling.
5. **Domain:** Containerization, build reproducibility, and isolated runtime security.
6. **Source:** `infrastructure/docker/Dockerfile`, `.dockerignore`, `CMakeLists.txt:120-143`, `backend/api/app.ts`, `backend/api/routes/index.ts`.
7. **Trade-offs:** Debian bookworm-slim base provides complete glibc/C++20/OpenMP compatibility without musl ABI discrepancies, with actual uncompressed image size measured at ~344.7 MB (`344,713,534 bytes` via `docker image inspect`).
8. **Scratch Storage Disclosure:** Docker scratch layers and container state are engine-managed in Docker daemon storage paths (`/var/lib/docker`); no RAM-only tmpfs storage is promised for image layers. Container scratch execution uses `--tmpfs /tmp`.

---

## Runtime Limitations & Known Diagnostics

1. **Current Image Qualification Scope:**
   The container image contains project manifests (`package.json`, `package-lock.json`, `tsconfig.json`) without host `node_modules` installed. The image is qualified for:
   - Native C++ indicator binary execution (`finance-indicators`),
   - Native C++ core application binary execution (`sovereign_wealth`),
   - Offline CLI scorecard recorded fixture calculation (`scorecard --schema 3 --fixture all-recorded --json`),
   - Ephemeral loopback API health inspection (`/health`) and unauthenticated access denial (`401 authentication_required`).
   Only `/health` and unauthenticated route denials are tested and qualified; unexercised HTTP endpoints and realtime socket features remain unverified until route-level integration completes.
2. **TypeScript Compiler Diagnostics (41 remaining diagnostics):**
   Running `npm run typecheck` currently emits 41 compiler diagnostics across unrelated backend and migration surfaces (reduced from 60 at baseline with 19 removed and zero added identities; not yet fully green). Node 24's native type-stripping runtime executes TypeScript files directly without invoking `tsc`.
3. **Loopback Network Isolation:**
   When running with `--network none`, external ingress and egress are completely blocked. However, the Linux network namespace loopback interface (`127.0.0.1` / `::1`) remains functional within the container, enabling ephemeral internal HTTP health probes and local unit testing.

---

## 4-Tier Container Runbook

### 1. Inspection & Diagnostic Probes (Read-Only)

```bash
# Check Docker daemon connectivity and version (Docker engine required on host)
docker version # Requires Docker 20.10+ (host running Docker 29.10.0)

# Inspect local image metadata, non-root user, and measured size
docker image inspect finance-refactor:local --format 'Id: {{.Id}} | User: {{.Config.User}} | Size: {{.Size}} bytes'

# Inspect shared library resolution for native binaries inside container
docker run \
  --rm \
  --entrypoint ldd \
  finance-refactor:local \
  /app/builds/native/sovereign_wealth # verifies libgomp.so.1 and stdlib
```

*Expected Healthy Signature:* `User: node`, non-root execution (UID 1000), all shared libraries resolved via `ldd`.  
*Failure Signature:* `not found` in `ldd` output, or unexpected build context transfer spikes indicating `.dockerignore` omission.

---

### 2. Remediation & Action (Build)

```bash
# Build minimal local runtime image and capture build log (pipefail avoids masking build failure)
(set -o pipefail && docker build \
  -t finance-refactor:local \
  -f infrastructure/docker/Dockerfile \
  . 2>&1 | tee /tmp/opencode/finance-docker-build.log)
```

---

### 3. Verification & Oracle Gate (Proof)

```bash
# Probe 1: Non-root execution gate (UID 1000)
docker run \
  --rm \
  --network none \
  --read-only \
  --tmpfs /tmp \
  --entrypoint id \
  finance-refactor:local \
  -u # must return 1000

# Probe 2: Native indicator CLI execution (isolated, read-only)
docker run \
  --rm \
  --network none \
  --read-only \
  --tmpfs /tmp \
  finance-refactor:local \
  sma 3 1 2 3 4 5 # expect: [null,null,2,3,4]

# Probe 3: Direct native indicator binary execution
docker run \
  --rm \
  --network none \
  --read-only \
  --tmpfs /tmp \
  --entrypoint finance-indicators \
  finance-refactor:local \
  ema 3 1 2 3 4 5 # expect: [null,null,2,3,4]

# Probe 4: Native sovereign_wealth binary --help execution
docker run \
  --rm \
  --network none \
  --read-only \
  --tmpfs /tmp \
  --entrypoint sovereign_wealth \
  finance-refactor:local \
  --help # expect: Sovereign C++ Core usage

# Probe 5: Native sovereign_wealth status probe with isolated tmp fixture
docker run \
  --rm \
  --network none \
  --read-only \
  --tmpfs /tmp \
  --entrypoint sh \
  finance-refactor:local \
  -c 'echo "{}" > /tmp/snap.json && sovereign_wealth status --snapshot /tmp/snap.json --quality /tmp/snap.json --json' # expect backend_status JSON

# Probe 6: Scorecard recorded fixture execution
docker run \
  --rm \
  --network none \
  --read-only \
  --tmpfs /tmp \
  finance-refactor:local \
  scorecard --schema 3 --fixture all-recorded --json # expect schema_version 3 JSON

# Probe 7: Ephemeral loopback API health and anonymous denial probe
docker run \
  --rm \
  --network none \
  --read-only \
  --tmpfs /tmp \
  -e SOVEREIGN_ALLOW_LOCAL_GUEST=false \
  --entrypoint node \
  finance-refactor:local \
  --input-type=module \
  --eval "
import assert from 'node:assert/strict';
import { server } from './backend/api/app.ts';
server.listen(0, '127.0.0.1', async () => {
  try {
    const addr = server.address();
    const base = 'http://127.0.0.1:' + addr.port;
    const health = await fetch(base + '/health');
    assert.equal(health.status, 200);
    for (const [method, route] of [
      ['GET', '/api/status'],
      ['GET', '/api/scorecard?refresh=true'],
      ['POST', '/api/order/execution-cycle'],
      ['POST', '/api/order/liquidation'],
    ]) {
      const res = await fetch(base + route, { method });
      assert.equal(res.status, 401);
    }
    console.log('EPHEMERAL_PROBE_SUCCESS');
  } finally {
    server.close();
  }
});
" # expect EPHEMERAL_PROBE_SUCCESS and exit code 0

# Run automated container test suite
node --test tests/container/smoke.test.ts # executes full verification suite
```

---

### 4. Rollback & Emergency Exit (Safety)

```bash
# Inspect running containers to check for any orphaned test instances
docker ps -a --filter "ancestor=finance-refactor:local" # lists any test containers

# Remove local image tag if rollback is needed
docker rmi finance-refactor:local # removes local image tag safely without altering source code
```

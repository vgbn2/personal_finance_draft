'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { STORAGE_DATA_DIR } = require('../../../shared/lib/runtime/paths');

const {
  HOST_BACKUP_MANIFEST_KIND,
  DEFAULT_DISK_PATH,
  checkRootDiskSpace,
  probeRunner,
  probeHost,
  probeResourceTelemetry,
  createHostBackup,
} = require('../../../shared/lib/runtime/host_maintenance');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sovereign-host-maintenance-'));
}

function writeResourceFixture(root, cgroupPath, pressure = 'some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n') {
  const procRoot = path.join(root, 'proc');
  const cgroupRoot = path.join(root, 'cgroup');
  const workerRoot = path.join(cgroupRoot, cgroupPath);
  fs.mkdirSync(path.join(procRoot, 'pressure'), { recursive: true });
  fs.mkdirSync(path.join(procRoot, 'self'), { recursive: true });
  fs.mkdirSync(workerRoot, { recursive: true });
  fs.writeFileSync(path.join(procRoot, 'meminfo'), 'MemTotal: 8192 kB\nMemAvailable: 4096 kB\n');
  fs.writeFileSync(path.join(procRoot, 'pressure', 'memory'), pressure);
  fs.writeFileSync(path.join(procRoot, 'self', 'cgroup'), `0::/${cgroupPath}\n`);
  fs.writeFileSync(path.join(workerRoot, 'memory.current'), '2048\n');
  fs.writeFileSync(path.join(workerRoot, 'memory.peak'), '4096\n');
  fs.writeFileSync(path.join(workerRoot, 'memory.max'), '8192\n');
  fs.writeFileSync(path.join(workerRoot, 'memory.events'), 'low 0\nhigh 2\nmax 0\noom 0\noom_kill 0\n');
  fs.writeFileSync(path.join(workerRoot, 'memory.pressure'), pressure);
  return { procRoot, cgroupRoot };
}

test('resource telemetry preserves raw PSI values without applying a policy threshold', () => {
  const root = tempDir();
  try {
    const pressure = 'some avg10=0.50 avg60=0.25 avg300=0.10 total=100\nfull avg10=0.10 avg60=0.05 avg300=0.01 total=20\n';
    const fixture = writeResourceFixture(root, 'system.slice/sv-host-health.service', pressure);
    const result = probeResourceTelemetry({
      now: Date.parse('2026-11-30T07:00:00Z'),
      procRoot: fixture.procRoot,
      cgroupRoot: fixture.cgroupRoot,
    });

    assert.equal(result.state, 'unknown');
    assert.equal(result.ok, null);
    assert.equal(result.coverage, 'incomplete');
    assert.deepEqual(result.policy, { state: 'unset' });
    assert.equal(result.scopes.host.state, 'unavailable');
    assert.equal(result.scopes.guest.state, 'unavailable');
    assert.equal(result.scopes.proc_view.memory.available_bytes, 4 * 1024 * 1024);
    assert.equal(result.scopes.worker.state, 'unavailable');
    assert.equal(result.scopes.health_container.memory.current_bytes, 2048);
    assert.equal(result.scopes.health_container.memory.peak_bytes, 4096);
    assert.equal(result.scopes.health_container.memory.events.high, 2);
    assert.deepEqual(result.scopes.health_container.memory.limit, { state: 'finite', bytes: 8192 });
    assert.equal(result.scopes.health_container.classification, 'psi_nonzero_observed');
    assert.equal(result.scopes.health_container.pressure.full.avg10, 0.10);
    assert.equal(result.scopes.health_container.pressure.full.total, 20);
    assert.equal(result.scopes.health_container.pressure.full.total_us, 20);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resource telemetry reports partial scopes incomplete rather than healthy', () => {
  const root = tempDir();
  try {
    const fixture = writeResourceFixture(root, 'docker/sv-host-health', 'some avg10=0 avg60=0 avg300=0 total=0\nfull avg10=0 avg60=0 avg300=0 total=0\n');
    const result = probeResourceTelemetry({
      procRoot: fixture.procRoot,
      cgroupRoot: fixture.cgroupRoot,
    });
    assert.equal(result.state, 'unknown');
    assert.equal(result.ok, null);
    assert.equal(result.scopes.host.state, 'unavailable');
    assert.equal(result.scopes.guest.state, 'unavailable');
    assert.equal(result.scopes.health_container.state, 'observed');
    assert.equal(result.scopes.health_container.classification, 'psi_zero_observed');
    assert.deepEqual(result.scopes.health_container.memory.limit, { state: 'finite', bytes: 8192 });

    const unavailable = probeResourceTelemetry({
      procRoot: fixture.procRoot,
      cgroupRoot: path.join(root, 'missing-cgroup'),
    });
    assert.equal(unavailable.scopes.health_container.state, 'unavailable');
    assert.equal(unavailable.scopes.host.state, 'unavailable');
    assert.equal(unavailable.state, 'unknown');
    assert.equal(unavailable.ok, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resource telemetry preserves prior OOM counters as history, not current failure', () => {
  const root = tempDir();
  try {
    const fixture = writeResourceFixture(root, 'docker/sv-host-health', 'some avg10=0 avg60=0 avg300=0 total=0\nfull avg10=0 avg60=0 avg300=0 total=0\n');
    fs.writeFileSync(path.join(fixture.cgroupRoot, 'docker/sv-host-health', 'memory.events'), 'low 0\nhigh 0\nmax 0\noom 2\noom_kill 1\n');
    const result = probeResourceTelemetry({ procRoot: fixture.procRoot, cgroupRoot: fixture.cgroupRoot });
    assert.equal(result.scopes.health_container.memory.events.oom, 2);
    assert.equal(result.scopes.health_container.memory.events.oom_kill, 1);
    assert.equal(result.state, 'unknown');
    assert.equal(result.ok, null);
    assert.equal(result.coverage, 'incomplete');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('cgroup memory limit distinguishes unlimited, zero, and missing', () => {
  const root = tempDir();
  try {
    const fixture = writeResourceFixture(root, 'limits');
    const directory = path.join(fixture.cgroupRoot, 'limits');
    fs.writeFileSync(path.join(directory, 'memory.max'), 'max\n');
    assert.deepEqual(probeResourceTelemetry({ procRoot: fixture.procRoot, cgroupRoot: fixture.cgroupRoot }).scopes.health_container.memory.limit, { state: 'unlimited', bytes: null });
    fs.writeFileSync(path.join(directory, 'memory.max'), '0\n');
    assert.deepEqual(probeResourceTelemetry({ procRoot: fixture.procRoot, cgroupRoot: fixture.cgroupRoot }).scopes.health_container.memory.limit, { state: 'zero', bytes: 0 });
    fs.unlinkSync(path.join(directory, 'memory.max'));
    assert.deepEqual(probeResourceTelemetry({ procRoot: fixture.procRoot, cgroupRoot: fixture.cgroupRoot }).scopes.health_container.memory.limit, { state: 'missing', reason: 'file_missing' });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('positive transient full PSI remains observation with policy unset', () => {
  const root = tempDir();
  try {
    const pressure = 'some avg10=0 avg60=0 avg300=0 total=0\nfull avg10=0.01 avg60=0 avg300=0 total=1200\n';
    const fixture = writeResourceFixture(root, 'docker/sv-host-health', pressure);
    const result = probeResourceTelemetry({ procRoot: fixture.procRoot, cgroupRoot: fixture.cgroupRoot });
    assert.equal(result.scopes.health_container.classification, 'psi_nonzero_observed');
    assert.equal(result.scopes.health_container.pressure.full.avg10, 0.01);
    assert.equal(result.scopes.health_container.pressure.full.total, 1200);
    assert.equal(result.scopes.health_container.pressure.full.total_us, 1200);
    assert.deepEqual(result.policy, { state: 'unset' });
    assert.equal(result.ok, null);
    assert.equal(result.reason, 'resource_scope_incomplete');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('non-Linux resource telemetry is unsupported without degrading existing health', () => {
  const result = probeResourceTelemetry({ platform: 'darwin' });
  assert.equal(result.state, 'unsupported_platform');
  assert.equal(result.ok, true);
  assert.equal(result.scopes.health_container.state, 'unsupported_platform');
});

test('probeHost keeps non-Linux resource telemetry unsupported without failing resource health', () => {
  const result = probeHost({ platform: 'darwin', checkRunner: false, tsDir: tempDir(), diskPath: os.tmpdir() });
  assert.equal(result.checks.resource_pressure.ok, true);
  assert.equal(result.checks.resource_pressure.reason, 'unsupported_platform');
});

test('resource telemetry marks the quant worker unavailable when its scope is not mounted', () => {
  const root = tempDir();
  try {
    const fixture = writeResourceFixture(root, 'docker/quant-worker', 'some avg10=0 avg60=0 avg300=0 total=0\n');
    const processDir = path.join(fixture.procRoot, '731');
    fs.mkdirSync(processDir);
    fs.writeFileSync(path.join(processDir, 'cmdline'), 'node\0tools/agent/quant_research_harness.js\0--once\0');
    fs.writeFileSync(path.join(processDir, 'cgroup'), '0::/docker/quant-worker\n');

    const result = probeResourceTelemetry({ procRoot: fixture.procRoot, cgroupRoot: fixture.cgroupRoot });

    assert.equal(result.scopes.worker.state, 'unavailable');
    assert.equal(result.scopes.worker.reason, 'worker_scope_not_exposed_to_container');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('probeRunner uses observable status freshness without claiming cross-container PID liveness', () => {
  const root = tempDir();
  try {
    const statusPath = path.join(root, 'status.json');
    fs.writeFileSync(statusPath, JSON.stringify({
      status: 'sleeping', pid: 42, updated_at: '2026-07-10T00:00:00.000Z',
    }));
    const now = Date.parse('2026-07-10T00:10:00.000Z');
    const fresh = probeRunner(statusPath, now, 15 * 60 * 1000, () => false);
    assert.equal(fresh.ok, true);
    assert.equal(Object.hasOwn(fresh, 'pid_alive'), false);
    assert.equal(Object.hasOwn(fresh, 'pid'), false);
    assert.equal(probeRunner(statusPath, now + 10 * 60 * 1000, 15 * 60 * 1000).reason, 'stale_status');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('probeHost combines canonical freshness, disk, and runner health', () => {
  const root = tempDir();
  try {
    const tsDir = path.join(root, 'ts');
    const statusPath = path.join(root, 'status.json');
    fs.mkdirSync(tsDir);
    const bin = path.join(tsDir, 'BTCUSDT_1m.bin');
    fs.writeFileSync(bin, 'bars');
    const now = Date.now();
    fs.utimesSync(bin, new Date(now - 1000), new Date(now - 1000));
    fs.writeFileSync(statusPath, JSON.stringify({ status: 'running', pid: 7, updated_at: new Date(now - 1000).toISOString() }));

    const resources = writeResourceFixture(path.join(root, 'resources'), 'health.service');

    const result = probeHost({
      now, tsDir, diskPath: root, statusPath, tsMaxAgeMs: 5000,
      runnerMaxAgeMs: 5000, minFreeBytes: 0, minFreePercent: 0,
      procRoot: resources.procRoot,
      cgroupRoot: resources.cgroupRoot,
    });
    assert.equal(result.ok, false);
    assert.equal(result.checks.canonical_data.reason, 'fresh');
    assert.equal(result.checks.disk.ok, true);
    assert.equal(result.checks.resource_pressure.ok, null);
    assert.equal(result.checks.resource_pressure.status, 'unknown');
    assert.equal(result.state, 'unknown');

    const pressure = 'some avg10=0.50 avg60=0.25 avg300=0.10 total=100\nfull avg10=0.10 avg60=0.05 avg300=0.01 total=20\n';
    fs.writeFileSync(path.join(resources.procRoot, 'pressure', 'memory'), pressure);
    fs.writeFileSync(path.join(resources.cgroupRoot, 'health.service', 'memory.pressure'), pressure);
    fs.utimesSync(bin, new Date(now - 10000), new Date(now - 10000));
    const stale = probeHost({
      now, tsDir, diskPath: root, statusPath, tsMaxAgeMs: 5000,
      runnerMaxAgeMs: 5000, minFreeBytes: 0, minFreePercent: 0,
      procRoot: resources.procRoot,
      cgroupRoot: resources.cgroupRoot,
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.checks.canonical_data.reason, 'stale');
    assert.equal(stale.checks.resource_pressure.ok, null);
    assert.equal(stale.checks.resource_pressure.reason, 'resource_scope_incomplete');
    assert.equal(stale.state, 'degraded');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('probeHost defaults disk usage to the mounted storage filesystem', () => {
  assert.equal(DEFAULT_DISK_PATH, STORAGE_DATA_DIR);
  const root = tempDir();
  try {
    const tsDir = path.join(root, 'ts');
    fs.mkdirSync(tsDir);
    fs.writeFileSync(path.join(tsDir, 'BTCUSDT_1m.bin'), 'bars');
    const result = probeHost({
      tsDir,
      checkRunner: false,
      tsMaxAgeMs: Number.MAX_SAFE_INTEGER,
      minFreeBytes: 0,
      minFreePercent: 0,
    });
    assert.equal(result.checks.disk.path, STORAGE_DATA_DIR);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('probeHost ignores fresh temp, metadata, and unrelated files for canonical freshness', () => {
  const root = tempDir();
  try {
    const tsDir = path.join(root, 'ts');
    fs.mkdirSync(tsDir);
    const now = Date.now();
    const staleBin = path.join(tsDir, 'BTCUSDT_1m.bin');
    fs.writeFileSync(staleBin, 'bars');
    fs.utimesSync(staleBin, new Date(now - 10000), new Date(now - 10000));
    for (const name of ['BTCUSDT_1m.bin.123.tmp', 'BTCUSDT_1m.meta.json', 'heartbeat.txt']) {
      const filePath = path.join(tsDir, name);
      fs.writeFileSync(filePath, 'fresh-but-not-canonical');
      fs.utimesSync(filePath, new Date(now - 1000), new Date(now - 1000));
    }

    const stale = probeHost({
      now,
      tsDir,
      diskPath: root,
      checkRunner: false,
      tsMaxAgeMs: 5000,
      minFreeBytes: 0,
      minFreePercent: 0,
    });
    assert.equal(stale.checks.canonical_data.reason, 'stale');
    assert.equal(stale.checks.canonical_data.newest_mtime, fs.statSync(staleBin).mtime.toISOString());

    fs.rmSync(staleBin);
    const missing = probeHost({
      now,
      tsDir,
      diskPath: root,
      checkRunner: false,
      minFreeBytes: 0,
      minFreePercent: 0,
    });
    assert.equal(missing.checks.canonical_data.reason, 'no_canonical_data');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createHostBackup publishes an immutable snapshot with checksums and no secrets', async () => {
  const root = tempDir();
  try {
    fs.mkdirSync(path.join(root, 'storage', 'data', 'ts'), { recursive: true });
    fs.mkdirSync(path.join(root, 'storage', 'data', 'cache'), { recursive: true });
    fs.mkdirSync(path.join(root, 'configs', 'system'), { recursive: true });
    fs.writeFileSync(path.join(root, 'storage', 'data', 'ts', 'BTCUSDT_1m.bin'), 'canonical-bars');
    fs.writeFileSync(path.join(root, 'storage', 'data', 'portfolio.json'), '{"cash":100}');
    fs.writeFileSync(path.join(root, 'configs', 'system', 'app.yaml'), 'mode: paper\n');
    fs.writeFileSync(path.join(root, '.env'), 'SECRET=must-not-copy\n');
    fs.writeFileSync(path.join(root, 'storage', 'data', 'cache', 'provider.json'), 'disposable');

    const backupRoot = path.join(root, 'backups');
    const sources = [
      path.join(root, 'storage', 'data', 'ts'),
      path.join(root, 'configs'),
      path.join(root, 'storage', 'data', 'portfolio.json'),
    ];
    const result = await createHostBackup({
      repoRoot: root, backupRoot, sources, timestamp: 'fixed', now: 0,
    });

    assert.equal(result.file_count, 3);
    assert.equal(fs.existsSync(path.join(result.backup_path, '.env')), false);
    assert.equal(fs.existsSync(path.join(result.backup_path, 'storage', 'data', 'cache', 'provider.json')), false);
    const manifest = JSON.parse(fs.readFileSync(path.join(result.backup_path, 'manifest.json'), 'utf8'));
    assert.equal(manifest.kind, HOST_BACKUP_MANIFEST_KIND);
    const bars = manifest.files.find((file) => file.path.endsWith('BTCUSDT_1m.bin'));
    assert.equal(bars.sha256, crypto.createHash('sha256').update('canonical-bars').digest('hex'));
    assert.equal(fs.readFileSync(path.join(result.backup_path, bars.path), 'utf8'), 'canonical-bars');

    await assert.rejects(
      createHostBackup({ repoRoot: root, backupRoot, sources, timestamp: 'fixed' }),
      /already exists/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createHostBackup rejects symlinks instead of following external data', async (t) => {
  const root = tempDir();
  try {
    const target = path.join(root, 'target.txt');
    const linked = path.join(root, 'config-link');
    fs.writeFileSync(target, 'outside');
    try { fs.symlinkSync(target, linked); } catch (error) {
      if (error.code === 'EPERM') return t.skip('symlinks unavailable');
      throw error;
    }
    await assert.rejects(
      createHostBackup({ repoRoot: root, backupRoot: path.join(root, 'backups'), sources: [linked], timestamp: 'link' }),
      /Refusing symlink/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createHostBackup rejects a backup destination nested inside a source before staging', async () => {
  const root = tempDir();
  try {
    const source = path.join(root, 'storage');
    const backupRoot = path.join(source, 'backups');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'portfolio.json'), '{}');
    await assert.rejects(createHostBackup({
      repoRoot: root,
      backupRoot,
      sources: [source],
      timestamp: 'recursive',
    }), /destination and source must not overlap/);
    assert.equal(fs.existsSync(backupRoot), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createHostBackup rejects a source nested inside the backup destination without deleting it', async () => {
  const root = tempDir();
  try {
    const backupRoot = path.join(root, 'backups');
    const source = path.join(backupRoot, 'operator-source');
    const sourceFile = path.join(source, 'keep.txt');
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(sourceFile, 'keep');
    await assert.rejects(createHostBackup({
      repoRoot: root,
      backupRoot,
      sources: [source],
      timestamp: 'dangerous',
      retentionMaxCount: 1,
    }), /destination and source must not overlap/);
    assert.equal(fs.readFileSync(sourceFile, 'utf8'), 'keep');
    assert.equal(fs.existsSync(path.join(backupRoot, 'dangerous')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function writeCompletedBackup(backupRoot, name, createdAt, sourceRoot = null) {
  const backupPath = path.join(backupRoot, name);
  fs.mkdirSync(backupPath, { recursive: true });
  const manifest = {
    kind: HOST_BACKUP_MANIFEST_KIND,
    version: 1,
    created_at: new Date(createdAt).toISOString(),
  };
  if (sourceRoot) manifest.source_root = sourceRoot;
  fs.writeFileSync(path.join(backupPath, 'manifest.json'), JSON.stringify(manifest));
  return backupPath;
}

test('createHostBackup applies max-age and max-count retention only after publishing a new backup', async () => {
  const root = tempDir();
  try {
    const source = path.join(root, 'configs');
    const backupRoot = path.join(root, 'backups');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'app.json'), '{}');
    const now = Date.parse('2026-07-10T12:00:00.000Z');
    const expired = writeCompletedBackup(backupRoot, 'expired', now - 10 * 86400000, root);
    const older = writeCompletedBackup(backupRoot, 'older', now - 2 * 86400000, root);
    const recent = writeCompletedBackup(backupRoot, 'recent', now - 86400000, root);
    const unknown = path.join(backupRoot, 'operator-notes');
    fs.mkdirSync(unknown);
    fs.writeFileSync(path.join(unknown, 'README'), 'do not delete');
    const foreign = path.join(backupRoot, 'foreign-manifest');
    fs.mkdirSync(foreign);
    fs.writeFileSync(path.join(foreign, 'manifest.json'), JSON.stringify({
      version: 1,
      created_at: new Date(now - 30 * 86400000).toISOString(),
    }));

    const result = await createHostBackup({
      repoRoot: root,
      backupRoot,
      sources: [source],
      timestamp: 'new',
      now,
      retentionMaxAgeMs: 7 * 86400000,
      retentionMaxCount: 2,
    });

    assert.equal(fs.existsSync(result.backup_path), true);
    assert.equal(fs.existsSync(expired), false);
    assert.equal(fs.existsSync(older), false);
    assert.equal(fs.existsSync(recent), true);
    assert.equal(fs.existsSync(unknown), true);
    assert.equal(fs.existsSync(foreign), true);
    assert.deepEqual(result.retention.pruned.sort(), [expired, older].sort());
    assert.equal(result.retention.eligible_count, 4);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createHostBackup only prunes backups with matching source_root provenance', async () => {
  const root = tempDir();
  try {
    const source = path.join(root, 'configs');
    const backupRoot = path.join(root, 'backups');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'app.json'), '{}');
    const now = Date.parse('2026-07-10T12:00:00.000Z');
    const matchingOld = writeCompletedBackup(backupRoot, 'matching-old', now - 10 * 86400000, root);
    const foreignOld = writeCompletedBackup(backupRoot, 'foreign-old', now - 10 * 86400000, path.join(root, 'elsewhere'));
    const legacyOld = writeCompletedBackup(backupRoot, 'legacy-old', now - 10 * 86400000);

    const result = await createHostBackup({
      repoRoot: root,
      backupRoot,
      sources: [source],
      timestamp: 'new-source-root',
      now,
      retentionMaxAgeMs: 7 * 86400000,
      retentionMaxCount: 1,
    });

    assert.equal(fs.existsSync(matchingOld), false);
    assert.equal(fs.existsSync(foreignOld), true);
    assert.equal(fs.existsSync(legacyOld), true);
    assert.deepEqual(result.retention.pruned, [matchingOld]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createHostBackup does not apply retention when the new backup fails', async () => {
  const root = tempDir();
  try {
    const backupRoot = path.join(root, 'backups');
    const existing = writeCompletedBackup(backupRoot, 'existing', 0);
    const outside = path.join(os.tmpdir(), `outside-${process.pid}-${Date.now()}.txt`);
    fs.writeFileSync(outside, 'outside');
    try {
      const failure = createHostBackup({
        repoRoot: root,
        backupRoot,
        sources: [outside],
        timestamp: 'failed',
        now: Date.parse('2026-07-10T12:00:00.000Z'),
        retentionMaxAgeMs: 0,
        retentionMaxCount: 1,
      });
      await assert.rejects(failure, /must be inside repository/);
    } finally {
      fs.rmSync(outside, { force: true });
    }
    assert.equal(fs.existsSync(existing), true);
    assert.equal(fs.existsSync(path.join(backupRoot, `failed.${process.pid}.tmp`)), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createHostBackup reports retention deletion failures without removing the published backup', async () => {
  const root = tempDir();
  try {
    const source = path.join(root, 'configs');
    const backupRoot = path.join(root, 'backups');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'app.json'), '{}');
    const oldBackup = writeCompletedBackup(backupRoot, 'old', 0, root);
    const result = await createHostBackup({
      repoRoot: root,
      backupRoot,
      sources: [source],
      timestamp: 'published',
      now: Date.parse('2026-07-10T12:00:00.000Z'),
      retentionMaxCount: 1,
      retentionRemoveBackup: () => { throw new Error('simulated delete denial'); },
    });

    assert.equal(result.ok, false);
    assert.equal(result.backup_ok, true);
    assert.equal(result.retention.ok, false);
    assert.deepEqual(result.retention.errors, [{ path: oldBackup, error: 'simulated delete denial' }]);
    assert.equal(fs.existsSync(result.backup_path), true);
    assert.equal(fs.existsSync(oldBackup), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createHostBackup rejects an invalid retention policy before publishing', async () => {
  const root = tempDir();
  try {
    const source = path.join(root, 'configs');
    const backupRoot = path.join(root, 'backups');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'app.json'), '{}');
    await assert.rejects(createHostBackup({
      repoRoot: root,
      backupRoot,
      sources: [source],
      timestamp: 'not-published',
      retentionMaxCount: 0,
    }), /positive integer/);
    assert.equal(fs.existsSync(path.join(backupRoot, 'not-published')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('checkRootDiskSpace passes when disk has ample free space', () => {
  const usage = checkRootDiskSpace('/', {
    diskUsage: () => ({ total_bytes: 100 * 1024 ** 3, free_bytes: 20 * 1024 ** 3, free_percent: 20 }),
  });
  assert.equal(usage.free_percent, 20);
});

test('checkRootDiskSpace throws ENOSPC when free bytes are below threshold', () => {
  assert.throws(() => {
    checkRootDiskSpace('/', {
      minFreeBytes: 1024 ** 3,
      minFreePercent: 5,
      diskUsage: () => ({ total_bytes: 100 * 1024 ** 3, free_bytes: 500 * 1024 ** 2, free_percent: 10 }),
    });
  }, (err) => err.code === 'ENOSPC' && /Root filesystem disk space exhausted/.test(err.message));
});

test('checkRootDiskSpace throws ENOSPC when free percent is below threshold', () => {
  assert.throws(() => {
    checkRootDiskSpace('/', {
      minFreeBytes: 1024 ** 3,
      minFreePercent: 5,
      diskUsage: () => ({ total_bytes: 100 * 1024 ** 3, free_bytes: 2 * 1024 ** 3, free_percent: 2 }),
    });
  }, (err) => err.code === 'ENOSPC' && /Root filesystem disk space exhausted/.test(err.message));
});

test('createHostBackup fails closed and creates no staging dir when root disk space is exhausted', async () => {
  const root = tempDir();
  try {
    const source = path.join(root, 'configs');
    const backupRoot = path.join(root, 'backups');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'app.json'), '{}');
    await assert.rejects(createHostBackup({
      repoRoot: root,
      backupRoot,
      sources: [source],
      timestamp: 'exhausted-test',
      checkRootDiskSpace: () => {
        const error = new Error('Root filesystem disk space exhausted: 200MB (1.5%) free on /');
        error.code = 'ENOSPC';
        throw error;
      },
    }), (err) => err.code === 'ENOSPC' && /disk space exhausted/.test(err.message));
    assert.equal(fs.existsSync(backupRoot), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('resource telemetry captures /proc/meminfo and cgroup v2 swap counters without breaking missing-swap fixtures', () => {
  const root = tempDir();
  try {
    const fixture = writeResourceFixture(root, 'lxc/114');
    fs.appendFileSync(path.join(fixture.procRoot, 'meminfo'), 'SwapTotal: 2048 kB\nSwapFree: 512 kB\n');
    const cgroupDir = path.join(fixture.cgroupRoot, 'lxc/114');
    fs.writeFileSync(path.join(cgroupDir, 'memory.swap.current'), '1048576\n');
    fs.writeFileSync(path.join(cgroupDir, 'memory.swap.max'), '2097152\n');

    const finite = probeResourceTelemetry({ procRoot: fixture.procRoot, cgroupRoot: fixture.cgroupRoot });
    assert.equal(finite.scopes.proc_view.memory.swap_total_bytes, 2048 * 1024);
    assert.equal(finite.scopes.proc_view.memory.swap_free_bytes, 512 * 1024);
    assert.equal(finite.scopes.proc_view.memory.swap_used_bytes, 1536 * 1024);
    assert.equal(finite.scopes.health_container.memory.swap.current_bytes, 1048576);
    assert.deepEqual(finite.scopes.health_container.memory.swap.limit, { state: 'finite', bytes: 2097152 });

    fs.writeFileSync(path.join(cgroupDir, 'memory.swap.max'), 'max\n');
    assert.deepEqual(
      probeResourceTelemetry({ procRoot: fixture.procRoot, cgroupRoot: fixture.cgroupRoot }).scopes.health_container.memory.swap.limit,
      { state: 'unlimited', bytes: null },
    );

    fs.writeFileSync(path.join(cgroupDir, 'memory.swap.max'), '0\n');
    assert.deepEqual(
      probeResourceTelemetry({ procRoot: fixture.procRoot, cgroupRoot: fixture.cgroupRoot }).scopes.health_container.memory.swap.limit,
      { state: 'zero', bytes: 0 },
    );

    fs.rmSync(path.join(cgroupDir, 'memory.swap.current'));
    fs.rmSync(path.join(cgroupDir, 'memory.swap.max'));
    const missing = probeResourceTelemetry({ procRoot: fixture.procRoot, cgroupRoot: fixture.cgroupRoot });
    assert.equal(missing.scopes.health_container.memory.swap.current_bytes, null);
    assert.deepEqual(missing.scopes.health_container.memory.swap.limit, { state: 'missing', reason: 'file_missing' });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createHostBackup excludes transient staging/lock files and attaches relativePath on copy failure', async () => {
  const root = tempDir();
  try {
    const tsDir = path.join(root, 'storage', 'data', 'ts');
    fs.mkdirSync(tsDir, { recursive: true });
    fs.writeFileSync(path.join(tsDir, 'SPY_1d.bin'), 'canonical');
    fs.writeFileSync(path.join(tsDir, 'SPY_1d.bin.123.tmp'), 'staging');
    fs.writeFileSync(path.join(tsDir, 'SPY_1d.bin.tmp.999'), 'staging-mid');
    fs.writeFileSync(path.join(tsDir, 'SPY_1d.bin.write.lock'), 'lock');

    const result = await createHostBackup({
      repoRoot: root,
      backupRoot: path.join(root, 'backups'),
      sources: [tsDir],
      timestamp: 'skip-transient',
      checkRootDisk: false,
    });
    assert.equal(result.file_count, 1);
    assert.deepEqual(result.files.map((f) => f.path), ['storage/data/ts/SPY_1d.bin']);

    const unreadableDir = path.join(tsDir, 'SPY_1d.bin');
    fs.rmSync(unreadableDir);
    fs.mkdirSync(unreadableDir);
    fs.writeFileSync(path.join(unreadableDir, 'nested.bin'), 'nested');
    fs.chmodSync(path.join(unreadableDir, 'nested.bin'), 0o000);
    if (process.getuid && process.getuid() !== 0) {
      await assert.rejects(
        createHostBackup({
          repoRoot: root,
          backupRoot: path.join(root, 'backups'),
          sources: [tsDir],
          timestamp: 'fail-relative',
          checkRootDisk: false,
        }),
        (err) => err.relativePath === 'storage/data/ts/SPY_1d.bin/nested.bin',
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

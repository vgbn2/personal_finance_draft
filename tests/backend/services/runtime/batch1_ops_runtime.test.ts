import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);

const {
  EXECUTION_ONLY_KEYS,
  validateCentralEnvironment,
} = require('../../../../backend/scripts/ops/central_host_preflight.ts') as {
  EXECUTION_ONLY_KEYS: string[];
  validateCentralEnvironment: (env: Record<string, string | undefined>) => {
    ok: boolean;
    checks: {
      no_execution_secrets: { ok: boolean; present_keys: string[] };
    };
  };
};

const {
  EXPECTED_COMPOSE_SERVICES,
  loadEnvironmentManifest,
} = require('../../../../backend/services/runtime/environment_manifest.ts') as {
  EXPECTED_COMPOSE_SERVICES: readonly string[];
  loadEnvironmentManifest: () => {
    compose_services: Record<string, { command_identity: string; mounts: readonly string[] }>;
  };
};

const {
  buildComposeServiceProjectionReport,
} = require('../../../../backend/scripts/ops/prepare_central_env.ts') as {
  buildComposeServiceProjectionReport: (env: Record<string, unknown>) => {
    ok: boolean;
    services: readonly { service: string; ok: boolean }[];
  };
};

const {
  DEFAULT_FEEDD_SOCKET_PATH,
  resolveFeeddSocketPath,
} = require('../../../../backend/services/runtime/paths.ts') as {
  DEFAULT_FEEDD_SOCKET_PATH: string;
  resolveFeeddSocketPath: (env?: Record<string, string | undefined>) => string;
};

const {
  probeResourceTelemetry,
} = require('../../../../backend/services/runtime/host_maintenance.ts') as {
  probeResourceTelemetry: (opts: {
    platform?: string;
    procRoot?: string;
    cgroupRoot?: string;
  }) => {
    scopes: {
      health_container: {
        state: string;
        classification?: string;
        memory?: { current_bytes: number };
      };
    };
  };
};

const {
  loadExternalQuoteProvider,
} = require('../../../../backend/scripts/data_ops/ingest_market_data/index.ts') as {
  loadExternalQuoteProvider: (provider: string) => Promise<{
    records: unknown[];
    provider_check: unknown;
    error: unknown;
  }>;
};

test('central host preflight rejects ALPACA_LIVE_API_KEY and ALPACA_LIVE_SECRET_KEY', () => {
  assert.ok(EXECUTION_ONLY_KEYS.includes('ALPACA_LIVE_API_KEY'));
  assert.ok(EXECUTION_ONLY_KEYS.includes('ALPACA_LIVE_SECRET_KEY'));

  const baseEnv: Record<string, string> = {
    SOVEREIGN_DEPLOYMENT_PROFILE: 'central-host',
    SOVEREIGN_RUNTIME_MODE: 'cloud-compute',
    LIVE_TRADING: 'false',
    SOVEREIGN_EXECUTION_AUTHORIZED: 'false',
    SOVEREIGN_WEB_BIND: '127.0.0.1',
    SOVEREIGN_API_TOKEN: 'a'.repeat(32),
    SOVEREIGN_CLIENT_TOKEN: 'b'.repeat(32),
    BACKFILL_INTERVAL_SECS: '1800',
    SOVEREIGN_AUTH_SESSION_TRACKING: 'true',
    SOVEREIGN_IP_CHANGE_POLICY: 'audit',
    SOVEREIGN_TRUST_PROXY: 'false',
  };

  assert.equal(validateCentralEnvironment(baseEnv).ok, true);

  const withLiveKey = validateCentralEnvironment({
    ...baseEnv,
    ALPACA_LIVE_API_KEY: 'live-key-fixture',
    ALPACA_LIVE_SECRET_KEY: 'live-secret-fixture',
  });
  assert.equal(withLiveKey.ok, false);
  assert.equal(withLiveKey.checks.no_execution_secrets.ok, false);
  assert.deepEqual(
    withLiveKey.checks.no_execution_secrets.present_keys.sort(),
    ['ALPACA_LIVE_API_KEY', 'ALPACA_LIVE_SECRET_KEY'],
  );
});

test('environment manifest syncs compose services, .ts command_identity paths, and ./ mounts', () => {
  const manifest = loadEnvironmentManifest();
  for (const requiredService of ['quant', 'feedd', 'searxng']) {
    assert.ok(EXPECTED_COMPOSE_SERVICES.includes(requiredService), `Missing service: ${requiredService}`);
    assert.ok(manifest.compose_services[requiredService], `Missing manifest service: ${requiredService}`);
  }
  for (const [name, service] of Object.entries(manifest.compose_services)) {
    assert.doesNotMatch(service.command_identity, /\.js(?:\s|$)/, `Stale .js command_identity in ${name}`);
    for (const mount of service.mounts) {
      assert.equal(mount.startsWith('../../'), false, `Stale ../../ mount in ${name}: ${mount}`);
    }
  }
  const report = buildComposeServiceProjectionReport({
    SOVEREIGN_API_TOKEN: 'a'.repeat(32),
    SOVEREIGN_CLIENT_TOKEN: 'b'.repeat(32),
    ALPACA_PAPER_API_KEY: 'k',
    ALPACA_PAPER_SECRET_KEY: 's',
    POLYMARKET_RESEARCH_SCOPE_FILE: 'scope.json',
  });
  assert.equal(report.ok, true);
  assert.equal(report.services.length, EXPECTED_COMPOSE_SERVICES.length);
});

test('resolveFeeddSocketPath aligns SOVEREIGN_FEEDD_SOCKET, SOVEREIGN_FEEDD_SOCK, and default', () => {
  assert.equal(DEFAULT_FEEDD_SOCKET_PATH, '/var/run/sovereign/feedd.sock');
  assert.equal(resolveFeeddSocketPath({}), '/var/run/sovereign/feedd.sock');
  assert.equal(resolveFeeddSocketPath({ SOVEREIGN_FEEDD_SOCK: '/tmp/legacy.sock' }), '/tmp/legacy.sock');
  assert.equal(
    resolveFeeddSocketPath({
      SOVEREIGN_FEEDD_SOCKET: '/var/run/sovereign/custom.sock',
      SOVEREIGN_FEEDD_SOCK: '/tmp/legacy.sock',
    }),
    '/var/run/sovereign/custom.sock',
  );
});

test('probeResourceTelemetry observes container cgroup at cgroupRoot when PSI is absent', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgroup-test-'));
  try {
    const procRoot = path.join(tmpDir, 'proc');
    const cgroupRoot = path.join(tmpDir, 'cgroup');
    fs.mkdirSync(path.join(procRoot, 'self'), { recursive: true });
    fs.mkdirSync(path.join(procRoot, 'pressure'), { recursive: true });
    fs.mkdirSync(cgroupRoot, { recursive: true });

    fs.writeFileSync(path.join(procRoot, 'self', 'cgroup'), '0::/system.slice/docker-abc.scope\n');
    fs.writeFileSync(path.join(procRoot, 'meminfo'), 'MemTotal: 8192000 kB\nMemAvailable: 4096000 kB\n');
    fs.writeFileSync(
      path.join(procRoot, 'pressure', 'memory'),
      'some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n',
    );
    fs.writeFileSync(path.join(cgroupRoot, 'memory.current'), '1048576\n');
    fs.writeFileSync(path.join(cgroupRoot, 'memory.max'), 'max\n');

    const telemetry = probeResourceTelemetry({ platform: 'linux', procRoot, cgroupRoot });
    assert.equal(telemetry.scopes.health_container.state, 'observed');
    assert.equal(telemetry.scopes.health_container.classification, 'psi_unavailable');
    assert.equal(telemetry.scopes.health_container.memory?.current_bytes, 1048576);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('loadExternalQuoteProvider suppresses ENOENT noise for missing headway_mt5_quotes.json', async () => {
  const prevAppData = process.env.APPDATA;
  const prevPath = process.env.SOVEREIGN_HEADWAY_MT5_QUOTES_PATH;
  const prevLegacy = process.env.HEADWAY_MT5_QUOTES_PATH;
  delete process.env.APPDATA;
  delete process.env.SOVEREIGN_HEADWAY_MT5_QUOTES_PATH;
  delete process.env.HEADWAY_MT5_QUOTES_PATH;
  try {
    const result = await loadExternalQuoteProvider('headway_mt5');
    assert.deepEqual(result, { records: [], provider_check: null, error: null });
  } finally {
    if (prevAppData !== undefined) process.env.APPDATA = prevAppData;
    if (prevPath !== undefined) process.env.SOVEREIGN_HEADWAY_MT5_QUOTES_PATH = prevPath;
    if (prevLegacy !== undefined) process.env.HEADWAY_MT5_QUOTES_PATH = prevLegacy;
  }
});

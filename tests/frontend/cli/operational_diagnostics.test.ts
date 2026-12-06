import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const cliEntry = fileURLToPath(new URL('../../../frontend/cli/sovereign_cli.ts', import.meta.url));

const diagnosticsMod = require('../../../frontend/cli/commands/operational/operational_diagnostics.ts');
const statusMod = require('../../../frontend/cli/commands/operational/status.ts');
const cockpitMod = require('../../../frontend/cli/commands/operational/cockpit.ts');
const marketMod = require('../../../frontend/cli/commands/operational/market_monitor.ts');
const updateMod = require('../../../frontend/cli/commands/operational/update.ts');

function parseLastJsonObject(raw: string): Record<string, any> {
  const trimmed = String(raw || '').trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  assert.ok(firstBrace !== -1 && lastBrace > firstBrace, `expected JSON object in output, got: ${trimmed.slice(0, 300)}`);
  return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
}

test('collectClusterHealthSnapshot returns deterministic structured health payloads offline', async () => {
  const healthyCoordinator = {
    nodeId: 'node-alpha',
    priority: 100,
    role: 'leader',
    isLeader: () => true,
    getClusterNodes: () => [
      { node_id: 'node-alpha', priority: 100, role: 'leader', status: 'healthy' },
      { node_id: 'node-beta', priority: 50, role: 'follower', status: 'healthy' },
    ],
    getLeader: () => ({ leader_id: 'node-alpha', expires_ms: Date.now() + 15000 }),
    pollRemotePeers: async () => [{ peer: 'http://127.0.0.1:9001', ok: true, latency_ms: 4 }],
  };

  const healthy = await diagnosticsMod.collectClusterHealthSnapshot(healthyCoordinator, 500);
  assert.equal(healthy.ok, true);
  assert.equal(healthy.node_id, 'node-alpha');
  assert.equal(healthy.is_leader, true);
  assert.deepEqual(healthy.report, {
    ok: true,
    healthy_nodes: 2,
    leader_elected: true,
    leader_id: 'node-alpha',
    reachable_peers: 1,
    unreachable_peers: 0,
    issues: [],
  });

  const degradedCoordinator = {
    nodeId: 'node-gamma',
    priority: 10,
    role: 'follower',
    isLeader: () => false,
    getClusterNodes: () => [{ node_id: 'node-gamma', priority: 10, role: 'follower', status: 'stale' }],
    getLeader: () => null,
    pollRemotePeers: async () => [{ peer: 'http://127.0.0.1:9999', ok: false, latency_ms: 10, error: 'ECONNREFUSED' }],
  };

  const degraded = await diagnosticsMod.collectClusterHealthSnapshot(degradedCoordinator, 500);
  assert.equal(degraded.ok, false);
  assert.equal(degraded.report.ok, false);
  assert.equal(degraded.report.healthy_nodes, 0);
  assert.equal(degraded.report.leader_elected, false);
  assert.equal(degraded.report.leader_id, null);
  assert.equal(degraded.report.reachable_peers, 0);
  assert.equal(degraded.report.unreachable_peers, 1);
  assert.equal(degraded.report.issues.length, 3);
});

test('collectRuntimeHealthSnapshot and collectDataStorageSnapshot return deterministic structured payloads offline', () => {
  const runtime = diagnosticsMod.collectRuntimeHealthSnapshot(root);
  assert.equal(runtime.ok, true);
  assert.equal(runtime.section, 'runtime');
  assert.equal(runtime.node, process.version);
  assert.equal(runtime.platform, process.platform);
  assert.equal(runtime.repo_root, root.replace(/\/$/, ''));
  assert.equal(runtime.package_json, true);
  assert.equal(runtime.gateway_launcher, true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-op-diag-'));
  try {
    const missingRuntime = diagnosticsMod.collectRuntimeHealthSnapshot(tmpDir);
    assert.equal(missingRuntime.ok, false);
    assert.equal(missingRuntime.package_json, false);

    const storage = diagnosticsMod.collectDataStorageSnapshot(tmpDir, { ensurePaperTrading: true });
    assert.equal(storage.ok, true);
    assert.equal(storage.section, 'data');
    assert.equal(storage.writable, true);
    assert.equal(storage.storage_root, path.join(tmpDir, 'storage', 'data'));
    assert.equal(storage.paper_trading.exists, true);
    assert.equal(storage.binary_ts.exists, false);
    assert.equal(storage.json_cache.exists, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('collectMarketHealthSummary normalizes market monitor service payloads and handles failures cleanly', async () => {
  const okSummary = await diagnosticsMod.collectMarketHealthSummary({
    service: {
      query: async () => ({
        ok: true,
        generated_at: '2026-12-05T00:00:00.000Z',
        degraded: false,
        degradation_reasons: [],
        counts: { price_bearing_total: 12, freshness: { fresh: 10, delayed: 2 } },
        rows: [{ symbol: 'BTCUSDT' }],
        pagination: { returned: 1, offset: 0, filtered_total: 12 },
      }),
    },
  });
  assert.equal(okSummary.ok, true);
  assert.equal(okSummary.configured_total, 12);
  assert.deepEqual(okSummary.freshness, { fresh: 10, delayed: 2 });
  assert.equal(okSummary.rows_returned, 1);
  assert.equal(okSummary.filtered_total, 12);
  assert.equal(marketMod.collectMarketHealthSummary, diagnosticsMod.collectMarketHealthSummary);

  const errSummary = await diagnosticsMod.collectMarketHealthSummary({
    service: {
      query: async () => {
        throw new Error('offline fixture unavailable');
      },
    },
  });
  assert.equal(errSummary.ok, false);
  assert.equal(errSummary.degraded, true);
  assert.equal(errSummary.error_code, 'market_monitor_query_failed');
});

test('sv doctor cluster --json and sv cluster doctor --json emit consistent cluster health reports', () => {
  const tmpClusterDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-cluster-diag-'));
  try {
    const env = {
      ...process.env,
      SOVEREIGN_CLUSTER_DIR: tmpClusterDir,
      SOVEREIGN_CLUSTER_PEERS: '',
      SOVEREIGN_NONINTERACTIVE: 'true',
    };
    const doctorRes = spawnSync(process.execPath, [cliEntry, 'doctor', 'cluster', '--json'], {
      cwd: root,
      encoding: 'utf8',
      env,
      timeout: 15000,
    });
    const clusterRes = spawnSync(process.execPath, [cliEntry, 'cluster', 'doctor', '--json'], {
      cwd: root,
      encoding: 'utf8',
      env,
      timeout: 15000,
    });

    const doctorPayload = parseLastJsonObject(doctorRes.stdout);
    const clusterPayload = parseLastJsonObject(clusterRes.stdout);

    assert.equal(doctorPayload.section, 'cluster');
    assert.equal(doctorPayload.command, 'doctor');
    assert.equal(clusterPayload.command, 'doctor');
    assert.equal(doctorPayload.ok, clusterPayload.ok);
    assert.deepEqual(doctorPayload.report, clusterPayload.report);
    assert.equal(doctorRes.status, clusterRes.status);
  } finally {
    fs.rmSync(tmpClusterDir, { recursive: true, force: true });
  }
});

test('status.ts and cockpit.ts preserve all exported functions and CLI JSON contracts', () => {
  const sharedCockpitExports = [
    'summarizeModelCard',
    'summarizeBacktestCard',
    'summarizeStatusCard',
    'summarizeFeaturesCard',
    'summarizeOptionsCard',
    'summarizePortfolioCard',
    'mergePolymarketIntoPortfolio',
    'buildCockpitModel',
    'quoteProviderHeaderState',
    'renderCockpit',
    'cockpitInspectPayload',
    'commandCockpit',
  ];
  for (const symbol of sharedCockpitExports) {
    assert.equal(typeof cockpitMod[symbol], 'function', `cockpit.ts must export ${symbol}`);
    assert.equal(statusMod[symbol], cockpitMod[symbol], `status.ts must re-export ${symbol} from cockpit.ts`);
  }

  for (const symbol of ['detectScopedSnapshot', 'buildRecoveredSnapshotFromHistory', 'loadStatusSnapshot', 'buildStatusPayload', 'commandStatus']) {
    assert.equal(typeof statusMod[symbol], 'function', `status.ts must export ${symbol}`);
  }

  const offlineModel = cockpitMod.buildCockpitModel({ quoteState: 'ok' });
  assert.equal(offlineModel.title, 'Sovereign CLI Cockpit');
  assert.equal(Array.isArray(offlineModel.cards), true);
  assert.equal(offlineModel.cards.length, 6);
  assert.equal(cockpitMod.cockpitInspectPayload('status')?.source !== undefined, true);

  const env = {
    ...process.env,
    SOVEREIGN_NONINTERACTIVE: 'true',
  };

  const statusRun = spawnSync(process.execPath, [cliEntry, 'status', '--json'], {
    cwd: root,
    encoding: 'utf8',
    env,
    timeout: 20000,
  });
  assert.equal(statusRun.status, 0, `sv status --json failed: ${statusRun.stderr}`);
  const statusJson = parseLastJsonObject(statusRun.stdout);
  assert.equal(typeof statusJson.phase, 'string');
  assert.equal(typeof statusJson.backend, 'string');
  assert.equal(typeof statusJson.quality, 'string');
  assert.equal(typeof statusJson.records, 'number');
  assert.ok(statusJson.runtime_policy && typeof statusJson.runtime_policy === 'object');

  const cockpitRun = spawnSync(process.execPath, [cliEntry, 'cockpit', '--json'], {
    cwd: root,
    encoding: 'utf8',
    env,
    timeout: 20000,
  });
  assert.equal(cockpitRun.status, 0, `sv cockpit --json failed: ${cockpitRun.stderr}`);
  const cockpitJson = parseLastJsonObject(cockpitRun.stdout);
  assert.equal(cockpitJson.title, 'Sovereign CLI Cockpit');
  assert.equal(Array.isArray(cockpitJson.cards), true);
  assert.equal(cockpitJson.cards.length, 6);
  assert.ok(cockpitJson.status && typeof cockpitJson.status.backend === 'string');
});

test('detectUpdateMode checks root docker-compose.yml and commandUpdate cites operator_promote.sh', async () => {
  const prevProfile = process.env.SOVEREIGN_DEPLOYMENT_PROFILE;
  delete process.env.SOVEREIGN_DEPLOYMENT_PROFILE;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-update-mode-'));
  try {
    assert.equal(updateMod.detectUpdateMode({}, { cwd: tmpDir, hasCmake: false }), 'dev');

    fs.writeFileSync(path.join(tmpDir, 'docker-compose.yml'), 'services: {}\n', 'utf8');
    assert.equal(updateMod.detectUpdateMode({}, { cwd: tmpDir, hasCmake: false }), 'ct');
  } finally {
    if (prevProfile === undefined) delete process.env.SOVEREIGN_DEPLOYMENT_PROFILE;
    else process.env.SOVEREIGN_DEPLOYMENT_PROFILE = prevProfile;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  let capturedErr = '';
  const origError = console.error;
  console.error = (...parts: unknown[]) => {
    capturedErr += parts.map((p) => String(p)).join(' ');
  };
  try {
    const exitCode = await updateMod.commandUpdate([]);
    assert.equal(exitCode, 1);
    assert.match(capturedErr, /backend\/scripts\/ops\/operator_promote\.sh/);
    assert.equal(capturedErr.includes('promote_release.sh'), false);
  } finally {
    console.error = origError;
  }
});

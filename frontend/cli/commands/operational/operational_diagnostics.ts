'use strict';

/**
 * CANONICAL OPERATIONAL DIAGNOSTICS COLLECTORS
 *
 * Centralizes shared cluster, runtime, storage, and market-health probes so
 * `health.ts`, `setup.ts`, `system_doctor.ts`, `market_monitor.ts`, `status.ts`,
 * and `cockpit.ts` consume a single source of truth instead of duplicating logic.
 */

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const A = require('../../lib/ansi.ts');
const paths = require('../../../../backend/services/runtime/paths.ts') as {
  REPO_ROOT: string;
  STORAGE_DATA_DIR: string;
};
const { getDefaultClusterCoordinator } = require('../../../../backend/services/runtime/cluster_coordinator.ts');
const {
  createDefaultMarketMonitorService,
} = require('../../../../backend/data/ingestion/streaming/monitor_service.ts');

export interface ClusterNode {
  node_id: string;
  priority: number;
  role: string;
  status: string;
}

export interface ClusterLeaderLease {
  leader_id: string;
  expires_ms: number;
  [key: string]: unknown;
}

export interface RemotePeerResult {
  peer: string;
  ok: boolean;
  latency_ms: number;
  error?: string | null;
}

export interface ClusterCoordinatorLike {
  nodeId: string;
  priority: number;
  role: string;
  isLeader: () => boolean;
  getClusterNodes: () => ClusterNode[];
  getLeader: () => ClusterLeaderLease | null;
  pollRemotePeers: (timeoutMs?: number) => Promise<RemotePeerResult[]>;
}

export interface ClusterDoctorReport {
  ok: boolean;
  healthy_nodes: number;
  leader_elected: boolean;
  leader_id: string | null;
  reachable_peers: number;
  unreachable_peers: number;
  issues: string[];
}

export interface ClusterHealthSnapshot {
  ok: boolean;
  node_id: string;
  priority: number;
  role: string;
  is_leader: boolean;
  leader: ClusterLeaderLease | null;
  nodes: ClusterNode[];
  remote_peers: RemotePeerResult[];
  report: ClusterDoctorReport;
}

export interface RuntimeHealthSnapshot {
  ok: boolean;
  section: 'runtime';
  node: string;
  platform: NodeJS.Platform;
  repo_root: string;
  cli_entry: string;
  gateway_launcher: boolean;
  package_json: boolean;
  node_modules: boolean;
}

export interface DataStorageSnapshot {
  ok: boolean;
  section: 'data';
  storage_root: string;
  writable: boolean;
  paper_trading: {
    path: string;
    exists: boolean;
  };
  binary_ts: {
    path: string;
    exists: boolean;
  };
  json_cache: {
    path: string;
    exists: boolean;
  };
}

export interface MarketMonitorQueryPayload {
  ok: boolean;
  error_code?: string;
  error?: string;
  generated_at?: string;
  degraded?: boolean;
  degradation_reasons?: string[];
  counts?: {
    price_bearing_total?: number;
    freshness?: Record<string, number>;
  };
  rows?: unknown[];
  pagination?: {
    returned: number;
    offset: number;
    filtered_total: number;
  };
}

export interface MarketMonitorServiceLike {
  query: (query: Record<string, string>) => Promise<MarketMonitorQueryPayload>;
}

export interface MarketHealthSummary {
  ok: boolean;
  generated_at: string | null;
  degraded: boolean;
  degradation_reasons: string[];
  configured_total: number;
  freshness: Record<string, number>;
  rows_returned: number;
  filtered_total: number;
  error_code?: string;
  error?: string;
}

let defaultMarketMonitorService: MarketMonitorServiceLike | null = null;

function getDefaultMarketMonitorService(): MarketMonitorServiceLike {
  if (!defaultMarketMonitorService) {
    defaultMarketMonitorService = createDefaultMarketMonitorService() as MarketMonitorServiceLike;
  }
  return defaultMarketMonitorService;
}

// Canonical cluster health collector shared by `sv cluster status`, `sv cluster doctor`, and `sv doctor cluster`.
// Reads local node heartbeats, active leader lease, and remote mesh peer reachability in one pass and computes the health report.
// Without a single collector, `cluster status`, `cluster doctor`, and `doctor cluster` drift in issue rules and duplicate peer polling.
async function collectClusterHealthSnapshot(
  coordinator: ClusterCoordinatorLike = getDefaultClusterCoordinator() as ClusterCoordinatorLike,
  timeoutMs = 1500,
): Promise<ClusterHealthSnapshot> {
  const nodes = (coordinator.getClusterNodes() || []) as ClusterNode[];
  const leader = coordinator.getLeader();
  const remotePeers = ((await coordinator.pollRemotePeers(timeoutMs)) || []) as RemotePeerResult[];

  const issues: string[] = [];
  const healthyNodes = nodes.filter((n) => n.status === 'healthy');
  if (!leader) issues.push('No active leader lease found in cluster');
  if (healthyNodes.length < 1) {
    issues.push('Zero healthy cluster nodes reporting heartbeats');
  }
  const offlinePeers = remotePeers.filter((r) => !r.ok);
  if (offlinePeers.length > 0) {
    issues.push(`${offlinePeers.length} remote peers unreachable: ${offlinePeers.map((p) => p.peer).join(', ')}`);
  }

  const report: ClusterDoctorReport = {
    ok: issues.length === 0,
    healthy_nodes: healthyNodes.length,
    leader_elected: Boolean(leader),
    leader_id: leader ? leader.leader_id : null,
    reachable_peers: remotePeers.filter((r) => r.ok).length,
    unreachable_peers: offlinePeers.length,
    issues,
  };

  return {
    ok: report.ok,
    node_id: coordinator.nodeId,
    priority: coordinator.priority,
    role: coordinator.role,
    is_leader: coordinator.isLeader(),
    leader,
    nodes,
    remote_peers: remotePeers,
    report,
  };
}

function renderClusterDoctorLines(snapshot: ClusterHealthSnapshot): string[] {
  const { report } = snapshot;
  const lines = [
    `${A.B_CYAN}SOVEREIGN CLUSTER DOCTOR${A.RESET}`,
    A.GRAY + '='.repeat(60) + A.RESET,
    `  Cluster Health : ${report.ok ? A.B_GREEN + 'PRISTINE' : A.B_RED + 'ATTENTION REQUIRED'}${A.RESET}`,
    `  Healthy Nodes  : ${report.healthy_nodes}`,
    `  Leader Status  : ${report.leader_elected ? A.GREEN + `ELECTED (${report.leader_id})` : A.RED + 'NO ACTIVE LEADER'}${A.RESET}`,
    `  Remote Peers   : ${report.reachable_peers} online / ${report.unreachable_peers} offline`,
  ];

  if (report.issues.length) {
    lines.push('', `${A.RED}Issues Detected:${A.RESET}`);
    for (const issue of report.issues) {
      lines.push(`  - ${issue}`);
    }
  }
  return lines;
}

// Canonical runtime environment health probe shared by `sv doctor runtime` and `system_doctor.ts`.
// Inspects Node runtime metadata and verifies presence of the CLI entrypoint, gateway launcher, package manifest, and dependencies.
// Without a shared probe, runtime doctor sections diverge on repo-root paths and required entrypoint checks.
function collectRuntimeHealthSnapshot(repoRoot?: string): RuntimeHealthSnapshot {
  const root = path.resolve(repoRoot || paths.REPO_ROOT);
  const cliEntry = path.join(root, 'frontend', 'cli', 'sovereign_cli.ts');
  const cliEntryExists = fs.existsSync(cliEntry);
  const gatewayLauncher = fs.existsSync(path.join(root, 'frontend', 'cli', 'lib', 'run_trade_gateway.ts'));
  const packageJson = fs.existsSync(path.join(root, 'package.json'));
  const nodeModules = fs.existsSync(path.join(root, 'node_modules'));

  return {
    ok: cliEntryExists && packageJson,
    section: 'runtime',
    node: process.version,
    platform: process.platform,
    repo_root: root,
    cli_entry: cliEntry,
    gateway_launcher: gatewayLauncher,
    package_json: packageJson,
    node_modules: nodeModules,
  };
}

// Canonical local data-storage directory probe shared by `sv doctor data` and `system_doctor.ts`.
// Resolves the storage root (`storage/data`), verifies or initializes `paper_trading`, checks writability, and reports `ts/` and `cache/` presence.
// Without a shared storage probe, `doctor data` and `system_doctor` duplicate path resolution and can disagree on writable storage roots.
function collectDataStorageSnapshot(
  repoRoot?: string,
  options: { storageDataDir?: string; ensurePaperTrading?: boolean } = {},
): DataStorageSnapshot {
  const root = path.resolve(repoRoot || paths.REPO_ROOT);
  const storageRoot = options.storageDataDir
    || (repoRoot ? path.join(root, 'storage', 'data') : (process.env.SOVEREIGN_STORAGE_DATA_DIR || paths.STORAGE_DATA_DIR));
  const paperTrading = path.join(storageRoot, 'paper_trading');
  const tsDir = path.join(storageRoot, 'ts');
  const cacheDir = path.join(storageRoot, 'cache');

  let writable = false;
  try {
    if (options.ensurePaperTrading !== false) {
      fs.mkdirSync(paperTrading, { recursive: true });
      fs.accessSync(paperTrading, fs.constants.W_OK);
      writable = true;
    } else if (fs.existsSync(storageRoot)) {
      fs.accessSync(storageRoot, fs.constants.W_OK);
      writable = true;
    }
  } catch {
    writable = false;
  }

  const paperTradingExists = fs.existsSync(paperTrading);
  return {
    ok: writable && (options.ensurePaperTrading === false || paperTradingExists),
    section: 'data',
    storage_root: storageRoot,
    writable,
    paper_trading: {
      path: paperTrading,
      exists: paperTradingExists,
    },
    binary_ts: {
      path: tsDir,
      exists: fs.existsSync(tsDir),
    },
    json_cache: {
      path: cacheDir,
      exists: fs.existsSync(cacheDir),
    },
  };
}

// Canonical market-health summary bridge wrapping the backend market monitor service.
// Queries the market monitor service and normalizes global freshness counts, degradation reasons, and pagination totals into a compact summary.
// Without this bridge, `market_monitor.ts`, `status.ts`, and `cockpit.ts` would each duplicate query orchestration and counter normalization.
async function collectMarketHealthSummary(
  options: { service?: MarketMonitorServiceLike; query?: Record<string, string> } = {},
): Promise<MarketHealthSummary> {
  const service = options.service || getDefaultMarketMonitorService();
  try {
    const payload = await service.query(options.query || { limit: '1' });
    const freshness = payload?.counts?.freshness || {};
    return {
      ok: Boolean(payload?.ok),
      generated_at: payload?.generated_at ?? null,
      degraded: Boolean(payload?.degraded),
      degradation_reasons: Array.isArray(payload?.degradation_reasons) ? payload.degradation_reasons : [],
      configured_total: Number(payload?.counts?.price_bearing_total ?? 0),
      freshness,
      rows_returned: Number(payload?.pagination?.returned ?? (Array.isArray(payload?.rows) ? payload.rows.length : 0)),
      filtered_total: Number(payload?.pagination?.filtered_total ?? 0),
      ...(payload?.error_code ? { error_code: payload.error_code } : {}),
      ...(payload?.error ? { error: payload.error } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      generated_at: null,
      degraded: true,
      degradation_reasons: ['market_monitor_query_failed'],
      configured_total: 0,
      freshness: {},
      rows_returned: 0,
      filtered_total: 0,
      error_code: 'market_monitor_query_failed',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

module.exports = {
  collectClusterHealthSnapshot,
  renderClusterDoctorLines,
  collectRuntimeHealthSnapshot,
  collectDataStorageSnapshot,
  collectMarketHealthSummary,
  getDefaultMarketMonitorService,
};

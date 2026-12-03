import { createRequire } from 'node:module';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import { REPO_ROOT } from '../../../services/runtime/paths.ts';

const require = createRequire(path.join(REPO_ROOT, 'backend', 'api', 'routes', 'system', 'cluster_routes.ts'));

type ClusterNode = { status?: string; [key: string]: unknown };
type ClusterLeader = { leader_id?: string | null; [key: string]: unknown } | null;
type ClusterCoordinator = {
  nodeId: string;
  priority: number;
  role: string;
  fencingToken: number;
  leaseTtlMs: number;
  isLeader(): boolean;
  getClusterNodes(): ClusterNode[];
  getLeader(): ClusterLeader;
  registerHeartbeat(metadata: Record<string, unknown>): unknown;
  evaluateElection(opts: { force: boolean }): unknown;
  acquireOrderLock(key: unknown, ttl: number): unknown;
  releaseOrderLock(key: unknown): unknown;
  stepDown(): unknown;
};

const { getDefaultClusterCoordinator } = require('../../../../shared/lib/runtime/cluster_coordinator.js') as {
  getDefaultClusterCoordinator: () => ClusterCoordinator;
};

type ClusterPayload = { ok?: boolean; error?: unknown } | null | undefined;
type ClusterQuery = {
  action?: unknown;
  command?: unknown;
  metadata?: unknown;
  idempotency_key?: unknown;
  key?: unknown;
  lock_ttl_ms?: unknown;
  ttl_ms?: unknown;
};

const MUTATION_ACTIONS = new Set([
  'heartbeat',
  'elect',
  'election',
  'lock',
  'acquire_lock',
  'unlock',
  'release_lock',
  'step_down',
]);

/**
 * What is it?
 *   High-availability cluster API route handler for /api/cluster/status.
 * What does it do?
 *   Exposes read-only cluster status/doctor diagnostics and POST-gated heartbeat, election, and lock mutations.
 * Why is it needed?
 *   Enforces HTTP method safety for cluster state mutations while keeping node discovery observable.
 */
const clusterRoutes = {
  path: '/api/cluster/status',
  status: (payload: ClusterPayload): number => {
    if (payload && payload.ok !== false) return 200;
    if (payload && payload.error && String(payload.error).startsWith('method_not_allowed')) return 405;
    return 500;
  },
  handle: async (
    query: ClusterQuery = {},
    ctx: { req?: Pick<IncomingMessage, 'method'> } = {},
  ): Promise<unknown> => {
    const coordinator = getDefaultClusterCoordinator();
    const action = String(query.action || query.command || 'status').toLowerCase();

    if (action === 'status' || action === 'nodes') {
      const nodes = coordinator.getClusterNodes();
      const leader = coordinator.getLeader();
      return {
        ok: true,
        node_id: coordinator.nodeId,
        priority: coordinator.priority,
        role: coordinator.role,
        is_leader: coordinator.isLeader(),
        leader,
        nodes,
      };
    }

    if (action === 'doctor') {
      const nodes = coordinator.getClusterNodes();
      const leader = coordinator.getLeader();
      const alive = nodes.filter((n) => n.status === 'healthy').length;
      const stale = nodes.filter((n) => n.status === 'unresponsive').length;
      return {
        ok: true,
        doctor: {
          cluster_healthy: alive > 0 && !!leader,
          leader_id: leader?.leader_id || null,
          alive_nodes: alive,
          stale_nodes: stale,
          fencing_token: coordinator.fencingToken,
          lease_ttl_ms: coordinator.leaseTtlMs,
          nodes,
        },
      };
    }

    if (
      MUTATION_ACTIONS.has(action) &&
      ctx.req &&
      ctx.req.method &&
      ctx.req.method.toUpperCase() !== 'POST'
    ) {
      return {
        ok: false,
        error: `method_not_allowed: mutating cluster action '${action}' requires POST`,
      };
    }

    if (action === 'heartbeat') {
      const metadata =
        query.metadata && typeof query.metadata === 'object'
          ? (query.metadata as Record<string, unknown>)
          : {};
      const hb = coordinator.registerHeartbeat(metadata);
      return {
        ok: true,
        heartbeat: hb,
      };
    }

    if (action === 'elect' || action === 'election') {
      const res = coordinator.evaluateElection({ force: true });
      return {
        ok: true,
        election: res,
      };
    }

    if (action === 'lock' || action === 'acquire_lock') {
      const key = query.idempotency_key || query.key;
      const ttl = Number.parseInt(String(query.lock_ttl_ms || query.ttl_ms || '60000'), 10);
      return coordinator.acquireOrderLock(key, ttl);
    }

    if (action === 'unlock' || action === 'release_lock') {
      const key = query.idempotency_key || query.key;
      return coordinator.releaseOrderLock(key);
    }

    if (action === 'step_down') {
      return coordinator.stepDown();
    }

    return {
      ok: false,
      error: `unrecognized_cluster_action: ${action}`,
    };
  },
};

export default clusterRoutes;

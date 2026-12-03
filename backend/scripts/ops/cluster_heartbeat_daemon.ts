#!/usr/bin/env node
'use strict';

export interface ClusterCoordinatorLike {
  allowAutoElect?: boolean;
  registerHeartbeat: (payload: { pid: number; uptime: number; timestamp: number }) => unknown;
  evaluateElection: () => unknown;
  getLeader: () => unknown;
  isLeader: () => boolean;
  stepDown: () => void;
}

const { getDefaultClusterCoordinator } = require('../../../shared/lib/runtime/cluster_coordinator.ts') as {
  getDefaultClusterCoordinator: () => ClusterCoordinatorLike;
};

// Process wrapper: invokes cluster coordinator heartbeat cycle with POSIX signal handlers and optional single-shot verification mode
function runClusterHeartbeat(
  args: string[] = process.argv.slice(2),
  coordinator: ClusterCoordinatorLike = getDefaultClusterCoordinator(),
) {
  const once = args.includes('--once');
  const intervalMs = Number(process.env.CLUSTER_HEARTBEAT_INTERVAL_MS || 5000);

  function tick() {
    const hb = coordinator.registerHeartbeat({
      pid: process.pid,
      uptime: process.uptime(),
      timestamp: Date.now(),
    });
    const leader = coordinator.allowAutoElect
      ? coordinator.evaluateElection()
      : coordinator.getLeader();
    return { hb, leader, isLeader: coordinator.isLeader() };
  }

  const initial = tick();
  if (once) {
    return initial;
  }

  const timer = setInterval(() => {
    try {
      tick();
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err));
      process.stderr.write(`[WARN] Heartbeat tick failed: ${error.message}\n`);
    }
  }, intervalMs);

  function shutdown() {
    clearInterval(timer);
    try {
      if (coordinator.isLeader()) {
        coordinator.stepDown();
      }
    } catch (err: unknown) {
      const error = err instanceof Error ? err : new Error(String(err));
      process.stderr.write(`[WARN] Cluster step down failed on shutdown: ${error.message}\n`);
    }
    process.exit(0);
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return timer;
}

if (require.main === module) {
  const result = runClusterHeartbeat();
  if (process.argv.includes('--once')) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  }
}

module.exports = { runClusterHeartbeat };

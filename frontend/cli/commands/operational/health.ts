'use strict';

/**
 * HIGH-AVAILABILITY CLUSTER OPERATIONAL CLI COMMAND
 *
 * Provides `sovereign cluster status`, `sovereign cluster elect`,
 * `sovereign cluster step-down`, and `sovereign cluster doctor` diagnostics
 * backed by the canonical `collectClusterHealthSnapshot` collector.
 */

const A = require('../../lib/ansi.ts');
const utils = require('../../lib/utils.ts');
const { printPayload, pageText } = utils;
const { getDefaultClusterCoordinator } = require('../../../../backend/services/runtime/cluster_coordinator.ts');
const {
  collectClusterHealthSnapshot,
  renderClusterDoctorLines,
} = require('./operational_diagnostics.ts');

async function commandCluster(args: string[]) {
  const sub = String(args[0] || 'status').toLowerCase();
  const coordinator = getDefaultClusterCoordinator();

  if (sub === 'status' || sub === 'list') {
    const snapshot = await collectClusterHealthSnapshot(coordinator, 1500);
    const { nodes, leader, remote_peers: remote } = snapshot;

    if (args.includes('--json')) {
      printPayload({
        ok: true,
        node_id: snapshot.node_id,
        priority: snapshot.priority,
        role: snapshot.role,
        is_leader: snapshot.is_leader,
        leader,
        nodes,
        remote_peers: remote,
      }, args);
      return 0;
    }

    const lines = [
      `${A.B_CYAN}SOVEREIGN CLUSTER STATUS${A.RESET}`,
      A.GRAY + '='.repeat(60) + A.RESET,
      `  Local Node ID : ${A.BOLD}${snapshot.node_id}${A.RESET} (Priority: ${snapshot.priority})`,
      `  Local Role    : ${snapshot.role === 'leader' ? A.B_GREEN + 'LEADER' : A.YELLOW + 'FOLLOWER'}${A.RESET}`,
      `  Active Leader : ${leader ? A.GREEN + leader.leader_id + A.RESET + ` (expires in ${Math.max(0, Math.round((leader.expires_ms - Date.now()) / 1000))}s)` : A.RED + 'NONE (ELECTION REQUIRED)' + A.RESET}`,
      '',
      `${A.BOLD}Cluster Nodes (${nodes.length}):${A.RESET}`,
    ];

    for (const n of nodes) {
      const isMe = n.node_id === snapshot.node_id;
      const statusColor = n.status === 'healthy' ? A.GREEN : A.RED;
      lines.push(`  • [${statusColor}${n.status.toUpperCase()}${A.RESET}] ${n.node_id} (prio: ${n.priority}, role: ${n.role}) ${isMe ? A.CYAN + '[SELF]' + A.RESET : ''}`);
    }

    if (remote.length) {
      lines.push('', `${A.BOLD}Remote Mesh Peers (${remote.length}):${A.RESET}`);
      for (const r of remote) {
        const icon = r.ok ? A.GREEN + 'ONLINE' : A.RED + 'OFFLINE';
        lines.push(`  • [${icon}${A.RESET}] ${r.peer} (${r.latency_ms}ms) ${r.error ? A.GRAY + `[${r.error}]` + A.RESET : ''}`);
      }
    }

    pageText(lines.join('\n'), args);
    return 0;
  }

  if (sub === 'elect' || sub === 'election') {
    const res = coordinator.evaluateElection({ force: true });
    printPayload({ ok: true, command: 'elect', result: res }, args);
    return res.ok ? 0 : 1;
  }

  if (sub === 'step_down' || sub === 'step-down') {
    const res = coordinator.stepDown();
    printPayload({ ok: true, command: 'step_down', result: res }, args);
    return res.ok ? 0 : 1;
  }

  if (sub === 'doctor') {
    const snapshot = await collectClusterHealthSnapshot(coordinator, 1500);
    const { report } = snapshot;

    if (args.includes('--json')) {
      printPayload({ ok: report.ok, command: 'doctor', report }, args);
      return report.ok ? 0 : 1;
    }

    pageText(renderClusterDoctorLines(snapshot).join('\n'), args);
    return report.ok ? 0 : 1;
  }

  printPayload({
    ok: false,
    error: `Unknown cluster subcommand: ${sub}. Available: status, elect, step-down, doctor`,
  }, args);
  return 1;
}

module.exports = { commandCluster };

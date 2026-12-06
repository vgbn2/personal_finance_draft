const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  ClusterCoordinator,
  DEFAULT_HEARTBEAT_TTL_MS,
  DEFAULT_LEASE_TTL_MS,
} = require('../../../../backend/services/runtime/cluster_coordinator.ts');

function withDirectory(run: (directory: string) => void): void {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-coordinator-'));
  try {
    run(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('source defaults and parsed peers are preserved', () => {
  const coordinator = new ClusterCoordinator({ directory: path.join(os.tmpdir(), 'unused-cluster-path'), peers: 'http://a, http://b' });
  assert.equal(DEFAULT_LEASE_TTL_MS, 15000);
  assert.equal(DEFAULT_HEARTBEAT_TTL_MS, 15000);
  assert.equal(coordinator.leaseTtlMs, 15000);
  assert.equal(coordinator.heartbeatTtlMs, 15000);
  assert.deepEqual(coordinator.peers, ['http://a', 'http://b']);
});

test('heartbeat registration and cluster listing use the real temporary filesystem', () => withDirectory((directory) => {
  const coordinator = new ClusterCoordinator({ directory, nodeId: 'node-alpha', priority: 100 });
  const heartbeat = coordinator.registerHeartbeat({ version: '1.0.0' });
  assert.equal(heartbeat.node_id, 'node-alpha');
  assert.equal(heartbeat.priority, 100);
  assert.equal(heartbeat.role, 'follower');
  assert.equal(coordinator.getClusterNodes()[0]?.status, 'healthy');
}));

test('election follows the highest-priority live node and publishes the leader lease', () => withDirectory((directory) => {
  const primary = new ClusterCoordinator({ directory, nodeId: 'node-primary', priority: 100, allowAutoElect: true });
  const standby = new ClusterCoordinator({ directory, nodeId: 'node-standby', priority: 50, allowAutoElect: true });
  primary.registerHeartbeat();
  standby.registerHeartbeat();
  assert.equal(standby.evaluateElection().role, 'follower');
  const election = primary.evaluateElection();
  assert.equal(election.role, 'leader');
  assert.equal(election.elected, true);
  assert.equal(primary.isLeader(), true);
  assert.equal(standby.getLeader()?.leader_id, 'node-primary');
}));

test('auto-election remains disabled by default and explicit force election works', () => withDirectory((directory) => {
  const coordinator = new ClusterCoordinator({ directory, nodeId: 'node-safe' });
  assert.equal(coordinator.evaluateElection().ok, false);
  const election = coordinator.evaluateElection({ force: true });
  assert.equal(election.role, 'leader');
  assert.equal(election.elected, true);
  assert.equal(coordinator.isLeader(), true);
}));

test('step-down preserves fencing epoch across a leader handoff', () => withDirectory((directory) => {
  const primary = new ClusterCoordinator({ directory, nodeId: 'node-a', priority: 100, allowAutoElect: true });
  const standby = new ClusterCoordinator({ directory, nodeId: 'node-b', priority: 50, allowAutoElect: true });
  primary.registerHeartbeat();
  standby.registerHeartbeat();
  assert.equal(primary.evaluateElection().fencing_token, 1);
  assert.equal(primary.assertOrderEpoch(1), true);
  primary.stepDown();
  const next = standby.evaluateElection();
  assert.equal(next.fencing_token, 2);
  assert.equal(standby.assertOrderEpoch(2), true);
  assert.throws(() => primary.assertOrderEpoch(1), /ERR_STALE_FENCING_TOKEN/);
}));

test('real exclusive filesystem lock blocks peer, releases and transfers ownership', () => withDirectory((directory) => {
  const first = new ClusterCoordinator({ directory, nodeId: 'node-1' });
  const second = new ClusterCoordinator({ directory, nodeId: 'node-2' });
  const key = 'order:BTCUSDT:buy:source-parity';
  const lockPath = first.getOrderLockPath(key);
  const acquired = first.acquireOrderLock(key, 10000);
  assert.equal(acquired.ok, true);
  assert.equal(fs.readFileSync(lockPath, 'utf8').includes('node-1'), true);
  assert.deepEqual(second.acquireOrderLock(key, 10000).reason, 'lock_held_by_peer');
  assert.equal(first.releaseOrderLock(key).released, true);
  assert.equal(second.acquireOrderLock(key, 10000).owner_node, 'node-2');
}));

test('failed lock deletion is reported without claiming release', () => withDirectory((directory) => {
  const coordinator = new ClusterCoordinator({ directory, nodeId: 'node-1' });
  const key = 'order:release-failure';
  assert.equal(coordinator.acquireOrderLock(key, 10000).acquired, true);
  const lockPath = coordinator.getOrderLockPath(key);
  fs.chmodSync(coordinator.locksDir, 0o500);
  try {
    const result = coordinator.releaseOrderLock(key);
    assert.equal(result.ok, false);
    assert.equal(result.released, false);
    assert.ok(result.error);
    assert.equal(fs.existsSync(lockPath), true);
  } finally {
    fs.chmodSync(coordinator.locksDir, 0o700);
  }
}));

test('stale fencing epochs are rejected by assertions and order-lock acquisition', () => withDirectory((directory) => {
  const primary = new ClusterCoordinator({ directory, nodeId: 'node-1', allowAutoElect: true });
  const next = new ClusterCoordinator({ directory, nodeId: 'node-2', allowAutoElect: true });
  primary.evaluateElection();
  assert.equal(primary.fencingToken, 1);
  fs.writeFileSync(primary.leasePath, JSON.stringify({
    leader_id: 'node-2', fencing_token: 2, expires_ms: Date.now() + 10000,
  }));
  assert.equal(primary.acquireOrderLock('stale-order', 5000, { fencing_token: 1 }).reason, 'stale_fencing_token');
  assert.throws(() => primary.assertOrderEpoch(1), /ERR_STALE_FENCING_TOKEN/);
  assert.equal(next.acquireOrderLock('current-order', 5000, { fencing_token: 2 }).ok, true);
}));

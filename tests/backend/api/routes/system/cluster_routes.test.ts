const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const routeMod = require('../../../../../backend/api/routes/system/cluster_routes.ts');
const route = routeMod.default || routeMod;
const { getDefaultClusterCoordinator } = require('../../../../../backend/services/runtime/cluster_coordinator.ts');

test('cluster route status policy and unknown action response preserve source behavior', async () => {
  assert.equal(route.path, '/api/cluster/status');
  assert.equal(route.status({ ok: true }), 200);
  assert.equal(route.status({ ok: false, error: 'method_not_allowed: POST required' }), 405);
  assert.equal(route.status({ ok: false, error: 'other' }), 500);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-route-'));
  try {
    getDefaultClusterCoordinator({ directory, nodeId: 'route-node' });
    assert.deepEqual(await route.handle({ action: 'unknown' }), {
      ok: false,
      error: 'unrecognized_cluster_action: unknown',
    });
    assert.equal(fs.existsSync(directory), true);
    assert.deepEqual(fs.readdirSync(directory), []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('status, doctor and method guard read only a coordinator rooted in the temp directory', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-route-'));
  try {
    const coordinator = getDefaultClusterCoordinator({ directory, nodeId: 'route-reader' });
    coordinator.registerHeartbeat();
    const status = await route.handle({ action: 'status' });
    assert.equal(status.ok, true);
    assert.equal(status.node_id, 'route-reader');
    assert.equal(status.nodes.length, 1);
    const doctor = await route.handle({ action: 'doctor' });
    assert.equal(doctor.ok, true);
    assert.equal(doctor.doctor.alive_nodes, 1);
    const denied = await route.handle({ action: 'heartbeat' }, { req: { method: 'GET' } });
    assert.equal(denied.ok, false);
    assert.match(denied.error, /^method_not_allowed:/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('cluster route local mutations preserve heartbeat and lock response shapes', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-route-'));
  try {
    getDefaultClusterCoordinator({ directory, nodeId: 'route-mutator' });
    const heartbeat = await route.handle({ action: 'heartbeat', metadata: { local: true } }, { req: { method: 'POST' } });
    assert.equal(heartbeat.ok, true);
    assert.equal(heartbeat.heartbeat.metadata.local, true);
    const locked = await route.handle({ action: 'lock', key: 'local-order' }, { req: { method: 'POST' } });
    assert.equal(locked.ok, true);
    assert.equal(locked.owner_node, 'route-mutator');
    const released = await route.handle({ action: 'unlock', key: 'local-order' }, { req: { method: 'POST' } });
    assert.deepEqual(released, { ok: true, released: true });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('cluster route reports an unsuccessful lock release as a server error', async (t: any) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-route-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const coordinator = getDefaultClusterCoordinator({ directory, nodeId: 'route-release-failure' });
  const key = 'local-release-failure';
  assert.equal(coordinator.acquireOrderLock(key, 10000).acquired, true);
  fs.chmodSync(coordinator.locksDir, 0o500);
  try {
    const result = await route.handle({ action: 'unlock', key }, { req: { method: 'POST' } });
    assert.equal(result.ok, false);
    assert.equal(result.released, false);
    assert.equal(route.status(result), 500);
    assert.equal(fs.existsSync(coordinator.getOrderLockPath(key)), true);
  } finally {
    fs.chmodSync(coordinator.locksDir, 0o700);
  }
});

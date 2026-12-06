const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  AuthSessionRegistry,
  DEFAULT_MAX_ENTRIES,
  DEFAULT_TTL_DAYS,
  VALID_IP_CHANGE_POLICIES,
  authSessionRegistry,
  evaluateIpRisk,
  isLoopbackIp,
  normalizeIp,
  parseBoolean,
  requestNetworkContext,
} = require('../../../../backend/api/auth/session_registry.ts');

const TEST_ROOT = path.join(os.tmpdir(), 'auth-session-registry');
const PRINCIPAL = { authenticated: true, session_id: 'session-one', id: 'user-one', identity_type: 'user', role: 'admin' };
const network = (source_ip: string | null, tunnel_opaque = false) => ({
  source_ip,
  socket_ip: source_ip,
  source: 'socket' as const,
  trust_proxy: false,
  tunnel_opaque,
});

function withRegistry<T>(run: (registryPath: string) => T): T {
  fs.mkdirSync(TEST_ROOT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'case-'));
  try {
    return run(path.join(dir, 'registry.json'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('source public exports, constants, IP normalization, and risk levels remain stable', () => {
  assert.ok(authSessionRegistry instanceof AuthSessionRegistry);
  assert.deepEqual(VALID_IP_CHANGE_POLICIES, ['audit', 'reauth']);
  assert.equal(DEFAULT_MAX_ENTRIES, 1000);
  assert.equal(DEFAULT_TTL_DAYS, 30);
  assert.equal(parseBoolean(' TRUE '), true);
  assert.equal(parseBoolean('false', true), false);
  assert.equal(parseBoolean('other', true), true);
  assert.equal(normalizeIp('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(normalizeIp('fe80::1%eth0'), 'fe80::1');
  assert.equal(normalizeIp('invalid'), null);
  assert.equal(isLoopbackIp('127.0.0.2'), true);
  assert.deepEqual(evaluateIpRisk('192.0.2.1', '198.51.100.2'), {
    level: 'elevated', reason: 'source_ip_changed', changed: true,
  });
  assert.equal(evaluateIpRisk('127.0.0.1', '198.51.100.2').reason, 'tunnel_endpoint_changed');
});

test('network context trusts only the explicitly enabled first forwarded IP', () => {
  const request = {
    socket: { remoteAddress: '10.0.0.4' },
    headers: { 'x-forwarded-for': '198.51.100.7, 10.0.0.3' },
  };
  assert.deepEqual(requestNetworkContext(request), {
    source_ip: '10.0.0.4', socket_ip: '10.0.0.4', source: 'socket', trust_proxy: false, tunnel_opaque: false,
  });
  assert.deepEqual(requestNetworkContext(request, { trustProxy: true }), {
    source_ip: '198.51.100.7', socket_ip: '10.0.0.4', source: 'trusted_proxy', trust_proxy: true, tunnel_opaque: false,
  });
  assert.equal(requestNetworkContext({ socket: { remoteAddress: '127.0.0.1' } }).tunnel_opaque, true);
});

test('recorded sessions survive registry restart and preserve schema and timestamp fields', () => {
  withRegistry((registryPath) => {
    const now = Date.parse('2026-07-01T12:00:00.000Z');
    const first = new AuthSessionRegistry({ enabled: true, registryPath, now: () => now });
    assert.equal(first.record(PRINCIPAL, network('198.51.100.1')).tracked, true);
    const persisted = JSON.parse(fs.readFileSync(registryPath, 'utf8')) as { schema_version: number; updated_at: string; sessions: Record<string, { first_ip: string; last_ip: string; ip_change_count: number }> };
    assert.equal(persisted.schema_version, 1);
    assert.equal(persisted.updated_at, new Date(now).toISOString());
    assert.deepEqual(persisted.sessions['session-one'], {
      principal_id: 'user-one', identity_type: 'user', role: 'admin',
      first_ip: '198.51.100.1', last_ip: '198.51.100.1', pending_ip: null,
      first_seen_at: new Date(now).toISOString(), last_seen_at: new Date(now).toISOString(),
      ip_change_count: 0, last_risk_reason: 'first_seen',
    });
    const restarted = new AuthSessionRegistry({ enabled: true, registryPath, now: () => now + 1000 });
    assert.equal(restarted.getActiveSessions('user-one').length, 1);
  });
});

test('reauth policy marks changed public IP pending and requires matching approval', () => {
  withRegistry((registryPath) => {
    let now = Date.parse('2026-07-01T12:00:00.000Z');
    const registry = new AuthSessionRegistry({ enabled: true, registryPath, policy: 'reauth', now: () => now });
    registry.record(PRINCIPAL, network('198.51.100.1'));
    now += 1000;
    const changed = registry.record(PRINCIPAL, network('203.0.113.9'));
    assert.equal(changed.allowed, false);
    assert.equal(changed.action, 'reauth');
    assert.equal(registry.getActiveSessions('user-one')[0]!.pending_ip, '203.0.113.9');
    assert.equal(registry.approvePending(PRINCIPAL, network('203.0.113.8')).allowed, false);
    assert.equal(registry.approvePending(PRINCIPAL, network('203.0.113.9')).action, 'reauth_approved');
    const approved = registry.getActiveSessions('user-one')[0]!;
    assert.equal(approved.last_ip, '203.0.113.9');
    assert.equal(approved.pending_ip, null);
    assert.equal(approved.ip_change_count, 1);
  });
});

test('loopback endpoint changes remain informational under reauth policy', () => {
  withRegistry((registryPath) => {
    const registry = new AuthSessionRegistry({ enabled: true, registryPath, policy: 'reauth', now: () => Date.now() });
    registry.record(PRINCIPAL, network('127.0.0.1', true));
    const changed = registry.record(PRINCIPAL, network('198.51.100.4'));
    assert.equal(changed.allowed, true);
    assert.equal(changed.risk.level, 'info');
    assert.equal(changed.risk.reason, 'tunnel_endpoint_changed');
  });
});

test('expired entries are pruned and individual/all-principal revocation persist', () => {
  withRegistry((registryPath) => {
    let now = Date.parse('2026-01-01T00:00:00.000Z');
    const registry = new AuthSessionRegistry({ enabled: true, registryPath, ttlDays: 1, now: () => now });
    registry.record(PRINCIPAL, network('198.51.100.1'));
    registry.record({ ...PRINCIPAL, session_id: 'session-two' }, network('198.51.100.2'));
    now += 2 * 24 * 60 * 60 * 1000;
    assert.equal(registry.getActiveSessions('user-one').length, 2);
    registry.persist(now);
    assert.deepEqual(registry.getActiveSessions('user-one'), []);
    assert.equal(registry.revokeSession('missing'), false);
    registry.record(PRINCIPAL, network('198.51.100.1'));
    assert.equal(registry.revokeSession('session-one'), true);
    registry.record(PRINCIPAL, network('198.51.100.1'));
    registry.record({ ...PRINCIPAL, session_id: 'session-three' }, network('198.51.100.3'));
    assert.equal(registry.revokeAllSessionsForPrincipal('user-one'), 2);
    assert.deepEqual(registry.getActiveSessions('user-one'), []);
  });
});

test('disabled registry and unauthenticated principals do not write state', () => {
  withRegistry((registryPath) => {
    const disabled = new AuthSessionRegistry({ enabled: false, registryPath });
    assert.equal(disabled.record(PRINCIPAL, network('198.51.100.1')).tracked, false);
    const enabled = new AuthSessionRegistry({ enabled: true, registryPath });
    assert.equal(enabled.record({ ...PRINCIPAL, authenticated: false }, network('198.51.100.1')).tracked, false);
    assert.equal(fs.existsSync(registryPath), false);
  });
});

test('corrupt registry fails closed for reauth and reports unavailable on approval', () => {
  withRegistry((registryPath) => {
    fs.mkdirSync(path.dirname(registryPath), { recursive: true });
    fs.writeFileSync(registryPath, '{broken');
    const registry = new AuthSessionRegistry({ enabled: true, registryPath, policy: 'reauth' });
    const result = registry.record(PRINCIPAL, network('198.51.100.1'));
    assert.equal(result.allowed, false);
    assert.equal(result.error, 'auth_session_registry_unavailable');
    assert.equal(registry.approvePending(PRINCIPAL, network('198.51.100.1')).error, 'auth_session_registry_unavailable');
  });
});

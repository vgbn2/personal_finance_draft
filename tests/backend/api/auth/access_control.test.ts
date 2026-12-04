const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  CLIENT_CAPABILITIES,
  constantTimeEqual,
  humanSessionId,
  isLocalGuestAllowed,
  isLoopbackRequest,
  parseUserRoleMap,
  requestTokens,
  resolveHumanRole,
  resolvePrincipal,
  resolveSocketPrincipal,
  tokenSessionId,
} = require('../../../../backend/api/auth/access_control.ts');
const { CAPABILITIES } = require('../../../../backend/api/auth/access_policy.ts');
const { createServicePrincipal } = require('../../../../backend/api/auth/service_principals.ts');

const localRequest = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };

test('constant-time token comparison rejects mismatched and empty input', () => {
  assert.equal(constantTimeEqual('secret', 'secret'), true);
  assert.equal(constantTimeEqual('secret', 'secreT'), false);
  assert.equal(constantTimeEqual('', ''), false);
});

test('extracts sovereign and bearer tokens while ignoring malformed authorization', () => {
  assert.deepEqual(requestTokens({ headers: {
    'x-sovereign-token': 'internal', authorization: '  bEaReR opaque-token  ',
  } }), [
    { value: 'internal', source: 'sovereign_header' },
    { value: 'opaque-token', source: 'bearer' },
  ]);
  assert.deepEqual(requestTokens({ headers: { authorization: 'Basic token' } }), []);
});

test('derives stable non-plaintext session identifiers with the source HMAC and scrypt rules', () => {
  assert.equal(tokenSessionId(null), null);
  assert.equal(tokenSessionId('opaque-token'), crypto.scryptSync('opaque-token', 'sovereign_session_salt', 32).toString('hex').slice(0, 24));
  assert.equal(humanSessionId(null), null);
  assert.equal(humanSessionId('user-1'), crypto.createHmac('sha256', 'sovereign_human_session_id')
    .update('human:user-1').digest('hex').slice(0, 24));
});

test('loopback authorization is revoked when forwarded client headers identify a remote peer', () => {
  assert.equal(isLoopbackRequest(localRequest), true);
  assert.equal(isLoopbackRequest({ socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: {} }), true);
  assert.equal(isLoopbackRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '198.51.100.7, 127.0.0.1' } }), false);
  assert.equal(isLoopbackRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-real-ip': '198.51.100.7' } }), false);
  assert.equal(isLoopbackRequest({ socket: { remoteAddress: '198.51.100.7' }, headers: {} }), false);
});

test('parses only valid non-service role assignments and applies trusted role precedence', () => {
  assert.deepEqual(parseUserRoleMap('{"alice":"operator","bad":"service","wrong":"admin"}'), { alice: 'operator' });
  assert.deepEqual(parseUserRoleMap('[]'), {});
  assert.deepEqual(parseUserRoleMap('{'), {});
  assert.equal(resolveHumanRole({ id: 'alice', app_metadata: { sovereign_role: 'viewer' } }, {
    SOVEREIGN_USER_ROLE_MAP: '{"alice":"analyst"}',
  }), 'analyst');
  assert.equal(resolveHumanRole({ app_metadata: { sovereign_role: 'owner' } }, {}), 'owner');
  assert.equal(resolveHumanRole({ app_metadata: { sovereign_role: 'service' } }, { SOVEREIGN_DEFAULT_USER_ROLE: 'service' }), 'viewer');
  assert.equal(resolveHumanRole({}, {}), 'viewer');
});

test('local guests are defaulted only in absence of configured tokens', () => {
  assert.equal(isLocalGuestAllowed({}), true);
  assert.equal(isLocalGuestAllowed({ SOVEREIGN_API_TOKEN: 'configured' }), false);
  assert.equal(isLocalGuestAllowed({ SOVEREIGN_ALLOW_LOCAL_GUEST: 'true', SOVEREIGN_API_TOKEN: 'configured' }), true);
  assert.equal(isLocalGuestAllowed({ SOVEREIGN_ALLOW_LOCAL_GUEST: 'false' }), false);
});

test('API token owner access is loopback-bound and rejects forwarded remote identity', async () => {
  const env = { SOVEREIGN_API_TOKEN: 'expected-token' };
  const principal = await resolvePrincipal({ ...localRequest, headers: { authorization: 'Bearer expected-token' } }, { env });
  assert.equal(principal.authenticated, true);
  assert.equal(principal.source, 'api_token');
  assert.equal(principal.role, 'owner');
  const denied = await resolvePrincipal({
    socket: { remoteAddress: '127.0.0.1' },
    headers: { authorization: 'Bearer expected-token', 'x-forwarded-for': '198.51.100.7' },
  }, { env });
  assert.equal(denied.authenticated, false);
  assert.equal(denied.source, 'invalid_credentials');
});

test('client token receives exactly the source client capability scope', async () => {
  const principal = await resolvePrincipal({ ...localRequest, headers: { 'x-sovereign-token': 'client-secret' } }, {
    env: { SOVEREIGN_CLIENT_TOKEN: 'client-secret' },
  });
  assert.equal(principal.authenticated, true);
  assert.deepEqual(principal.capabilities, CLIENT_CAPABILITIES);
  assert.deepEqual(principal.capabilities, [CAPABILITIES.STATUS_READ, CAPABILITIES.DATA_READ, CAPABILITIES.RESEARCH_READ]);
});

test('service bearer authentication uses actual scrypt registry token verification', async (t: any) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'access-control-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const registry = path.join(directory, 'principals.json');
  const created = createServicePrincipal({ id: 'worker-one', capabilities: [CAPABILITIES.DATA_READ] }, { path: registry });
  const principal = await resolvePrincipal({ ...localRequest, headers: { authorization: `Bearer ${created.token}` } }, {
    env: { SOVEREIGN_SERVICE_PRINCIPALS_PATH: registry },
  });
  assert.equal(principal.authenticated, true);
  assert.equal(principal.id, 'worker-one');
  assert.deepEqual(principal.capabilities, [CAPABILITIES.DATA_READ]);
  const invalid = await resolvePrincipal({ ...localRequest, headers: { authorization: 'Bearer wrong-token-is-long-but-invalid' } }, {
    env: { SOVEREIGN_SERVICE_PRINCIPALS_PATH: registry, SOVEREIGN_ALLOW_LOCAL_GUEST: 'false' },
  });
  assert.equal(invalid.authenticated, false);
  assert.equal(invalid.source, 'invalid_credentials');
});

test('human auth uses the auth provider result and socket handshakes forward bearer identity', async () => {
  let calls = 0;
  const getAuthStatusFn = async () => {
    calls += 1;
    return { authenticated: true, user: { id: 'human-1', app_metadata: { sovereign_role: 'analyst' } } };
  };
  const human = await resolvePrincipal({ ...localRequest, headers: { authorization: 'Bearer opaque-auth' } }, {
    env: {}, getAuthStatusFn,
  });
  assert.equal(human.authenticated, true);
  assert.equal(human.role, 'analyst');
  assert.equal(human.source, 'local_auth');
  const socket = await resolveSocketPrincipal({
    handshake: { auth: { token: 'opaque-auth' } }, request: localRequest,
  }, { env: {}, getAuthStatusFn });
  assert.equal(socket.id, 'human-1');
  assert.equal(calls, 2);
});

test('unknown bearer remains denied when the auth provider reports unauthenticated', async () => {
  const denied = await resolvePrincipal({ ...localRequest, headers: { authorization: 'Bearer opaque-auth' } }, {
    env: { SOVEREIGN_ALLOW_LOCAL_GUEST: 'false' },
    getAuthStatusFn: async () => ({ authenticated: false, user: null }),
  });
  assert.equal(denied.authenticated, false);
  assert.equal(denied.source, 'invalid_credentials');
});

test('socket resolver handles absent sockets as anonymous', async () => {
  const principal = await resolveSocketPrincipal(null, { env: { SOVEREIGN_ALLOW_LOCAL_GUEST: 'false' } });
  assert.equal(principal.authenticated, false);
  assert.equal(principal.source, 'none');
});

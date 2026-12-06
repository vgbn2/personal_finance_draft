import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const crypto = require('node:crypto') as typeof import('node:crypto');
const {
  CAPABILITIES,
  buildPrincipal,
  capabilitiesForRole,
  normalizeRole,
} = require('./access_policy.ts');
const { authenticateServiceToken } = require('./service_principals.ts');
const defaultAuthClient = require('../services/supabase_client.ts');

const CLIENT_CAPABILITIES = Object.freeze([
  CAPABILITIES.STATUS_READ,
  CAPABILITIES.DATA_READ,
  CAPABILITIES.RESEARCH_READ,
]);

interface RequestToken {
  value: string;
  source: 'sovereign_header' | 'bearer';
}

interface RequestLike {
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string | undefined } | null;
}

interface SocketLike {
  handshake?: { auth?: { token?: unknown } };
  request?: { socket?: { remoteAddress?: string | undefined } | null };
}

function constantTimeEqual(left: unknown, right: unknown): boolean {
  const leftBuffer = Buffer.from(String(left || ''));
  const rightBuffer = Buffer.from(String(right || ''));
  if (leftBuffer.length !== rightBuffer.length || leftBuffer.length === 0) return false;
  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function requestTokens(req: RequestLike | null | undefined): RequestToken[] {
  const tokens: RequestToken[] = [];
  const sovereignToken = req && req.headers
    ? req.headers['x-sovereign-token']
    : null;
  if (typeof sovereignToken === 'string' && sovereignToken) {
    tokens.push({ value: sovereignToken, source: 'sovereign_header' });
  }
  const authorization = req && req.headers
    ? req.headers.authorization
    : null;
  if (typeof authorization === 'string') {
    const trimmed = authorization.trim();
    if (trimmed.length > 7 && trimmed.slice(0, 7).toLowerCase() === 'bearer ') {
      const token = trimmed.slice(7).trim();
      if (token) tokens.push({ value: token, source: 'bearer' });
    }
  }
  return tokens;
}

function tokenSessionId(opaqueAuthBearer: unknown): string | null {
  if (!opaqueAuthBearer) return null;
  return crypto.scryptSync(String(opaqueAuthBearer), 'sovereign_session_salt', 32).toString('hex').slice(0, 24);
}

function isLoopbackAddress(addr: unknown): boolean {
  const s = String(addr || '').trim();
  return s === '127.0.0.1' || s === '::1' || s === '::ffff:127.0.0.1';
}

function isLoopbackRequest(req: RequestLike | null | undefined): boolean {
  const address = req && req.socket ? String(req.socket.remoteAddress || '') : '';
  if (!address || !isLoopbackAddress(address)) return false;

  // Screening reverse proxy headers: prevent remote callers from inheriting loopback operator privileges
  if (req && req.headers) {
    const forwardedFor = req.headers['x-forwarded-for'];
    if (forwardedFor) {
      const clientIp = String(forwardedFor).split(',')[0]?.trim() ?? '';
      if (!isLoopbackAddress(clientIp)) return false;
    }
    const realIp = req.headers['x-real-ip'];
    if (realIp && !isLoopbackAddress(realIp)) return false;
  }

  return true;
}

function humanSessionId(userId: unknown): string | null {
  if (!userId) return null;
  return crypto.createHmac('sha256', 'sovereign_human_session_id').update(`human:${String(userId)}`).digest('hex').slice(0, 24);
}

function parseUserRoleMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const roles: Record<string, string> = {};
    for (const [userId, role] of Object.entries(parsed as Record<string, unknown>)) {
      const normalized = normalizeRole(role);
      if (userId && normalized && normalized !== 'service') roles[String(userId)] = normalized;
    }
    return roles;
  } catch {
    return {};
  }
}

function resolveHumanRole(
  user: { id?: string; app_metadata?: { sovereign_role?: unknown } } | null | undefined,
  env: Record<string, string | undefined> = process.env,
): string {
  const roleMap = parseUserRoleMap(env.SOVEREIGN_USER_ROLE_MAP);
  if (user && user.id && roleMap[user.id]) return roleMap[user.id]!;
  const trustedClaim = user && (
    user.app_metadata && user.app_metadata.sovereign_role
  );
  const claimedRole = normalizeRole(trustedClaim);
  if (claimedRole && claimedRole !== 'service') return claimedRole;
  const fallback = normalizeRole(env.SOVEREIGN_DEFAULT_USER_ROLE, 'viewer');
  return fallback === 'service' ? 'viewer' : fallback;
}

function isLocalGuestAllowed(env: Record<string, string | undefined> = process.env): boolean {
  if (env.SOVEREIGN_ALLOW_LOCAL_GUEST === 'true') return true;
  if (env.SOVEREIGN_ALLOW_LOCAL_GUEST === 'false') return false;
  return !env.SOVEREIGN_API_TOKEN && !env.SOVEREIGN_CLIENT_TOKEN;
}

async function resolvePrincipal(
  req: RequestLike | null | undefined,
  {
    env = process.env,
    getAuthStatusFn = defaultAuthClient.getAuthStatus,
  }: {
    env?: Record<string, string | undefined>;
    getAuthStatusFn?: (req: RequestLike) => Promise<{ authenticated?: boolean; user?: { id?: string; app_metadata?: { sovereign_role?: unknown } } }>;
  } = {},
): Promise<Record<string, unknown>> {
  const apiToken = String(env.SOVEREIGN_API_TOKEN || '');
  const clientToken = String(env.SOVEREIGN_CLIENT_TOKEN || '');
  const tokens = requestTokens(req);

  for (const token of tokens) {
    const service = authenticateServiceToken(token.value, { env });
    if (service) return service;
  }

  for (const token of tokens) {
    if (isLoopbackRequest(req) && apiToken && constantTimeEqual(token.value, apiToken)) {
      return buildPrincipal({
        id: 'host-api',
        identityType: 'service',
        role: 'owner',
        authenticated: true,
        source: 'api_token',
        sessionId: tokenSessionId(token.value),
      });
    }
  }

  for (const token of tokens) {
    if (isLoopbackRequest(req) && clientToken && constantTimeEqual(token.value, clientToken)) {
      return buildPrincipal({
        id: 'remote-client',
        identityType: 'service',
        role: 'service',
        capabilities: CLIENT_CAPABILITIES,
        authenticated: true,
        source: 'client_token',
        sessionId: tokenSessionId(token.value),
      });
    }
  }

  const bearer = tokens.find((token) => token.source === 'bearer');
  if (bearer && bearer.value !== 'local-operator-token' && typeof getAuthStatusFn === 'function' && req) {
    const auth = await getAuthStatusFn(req);
    if (auth && auth.authenticated === true) {
      const user = auth.user || {};
      const role = resolveHumanRole(user, env);
      return buildPrincipal({
        id: user.id || 'local-user',
        identityType: 'human',
        role,
        capabilities: capabilitiesForRole(role),
        authenticated: true,
        source: 'local_auth',
        sessionId: humanSessionId(user.id || 'local-user'),
      });
    }
  }

  // Auto-grant operator role on loopback interface for local development when guest access is permitted
  const isLocalGuestCandidate = tokens.length === 0
    || (tokens.length === 1 && tokens[0]!.value === 'local-operator-token');

  if (isLoopbackRequest(req) && isLocalGuestAllowed(env) && isLocalGuestCandidate) {
    return buildPrincipal({
      id: 'local-operator',
      identityType: 'human',
      role: 'operator',
      capabilities: capabilitiesForRole('operator'),
      authenticated: true,
      source: 'local_guest',
      sessionId: humanSessionId('local-operator'),
    });
  }

  return buildPrincipal({
    source: tokens.length > 0 ? 'invalid_credentials' : 'none',
  });
}

async function resolveSocketPrincipal(
  socket: SocketLike | null | undefined,
  options: Parameters<typeof resolvePrincipal>[1] = {},
): Promise<Record<string, unknown>> {
  if (!socket) {
    console.warn('[SECURITY] resolveSocketPrincipal called with null/undefined socket');
    return buildPrincipal({ source: 'none' });
  }
  const token = socket.handshake
    && socket.handshake.auth
    && typeof socket.handshake.auth.token === 'string'
    ? socket.handshake.auth.token
    : '';
  const request: RequestLike = {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    socket: socket.request ? socket.request.socket ?? null : null,
  };
  return resolvePrincipal(request, options);
}

export {
  CLIENT_CAPABILITIES,
  constantTimeEqual,
  parseUserRoleMap,
  requestTokens,
  resolveHumanRole,
  resolvePrincipal,
  resolveSocketPrincipal,
  humanSessionId,
  isLocalGuestAllowed,
  isLoopbackRequest,
  tokenSessionId,
};

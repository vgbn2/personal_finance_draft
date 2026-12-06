import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { URL } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { requestLogger } from './middleware/logger.ts';
import ROUTES from './routes/index.ts';
import type { ApiRouteHandler } from './routes/index.ts';
import {
  hasValidMcpGateToken,
  isMcpRequest,
  isMcpAllowed,
  redactDeep,
} from '../mcp/gate.ts';

import { REPO_ROOT as SHARED_REPO_ROOT } from '../services/runtime/paths.ts';

const __filename = path.join(SHARED_REPO_ROOT, 'backend', 'api', 'app.ts');
const __dirname = path.dirname(__filename);
const require = createRequire(__filename);

type AuthDecision = {
  allowed: boolean;
  authenticated: boolean;
  reason: string;
  required: string[];
};

type Principal = {
  id?: string;
  [key: string]: unknown;
};

type NetworkContext = {
  source_ip?: string;
  [key: string]: unknown;
};

type SessionRiskDecision = {
  allowed: boolean;
  action?: string;
  risk: { reason?: string; [key: string]: unknown };
};

type AppRequest = IncomingMessage & {
  sovereignPrincipal?: Principal;
  sovereignAuthorization?: AuthDecision;
  sovereignNetwork?: NetworkContext;
  sovereignSessionRisk?: SessionRiskDecision;
};

type SocketData = {
  sovereignPrincipal?: Principal;
  sovereignNetwork?: NetworkContext;
};

type RealtimeSocket = {
  id: string;
  handshake?: { auth?: { token?: unknown } };
  request: AppRequest;
  data: SocketData;
  join(room: string): unknown;
  emit(event: string, payload: unknown): unknown;
  on(event: string, listener: () => void): unknown;
};

type SocketServer = {
  use(middleware: (socket: RealtimeSocket, next: (error?: Error) => void) => void | Promise<void>): void;
  on(event: 'connection', listener: (socket: RealtimeSocket) => void): void;
  to(room: string): { emit(event: string, payload: unknown): unknown };
};

type HttpError = Error & {
  statusCode?: number;
  data?: { code: string; required_capabilities?: string[] };
};

type BodyState = {
  raw: string;
  bytes: number;
  exceeded: boolean;
};

type GlobalWithSovereignIo = typeof globalThis & {
  sovereignIo?: SocketServer | null;
};

const {
  backendUniverse,
  backendDataSummary,
  backendStatus,
  DEFAULT_SNAPSHOT,
} = require('./services/cli_executor.ts') as {
  backendUniverse: (query: Record<string, unknown>) => unknown;
  backendDataSummary: (query: Record<string, unknown>) => unknown;
  backendStatus: (query: Record<string, unknown>) => unknown;
  DEFAULT_SNAPSHOT: string;
};

const {
  CLIENT_ROUTE_CAPABILITIES,
  CAPABILITIES,
  PROTECTED_GET_CAPABILITIES,
  authorize,
  requiredCapabilities,
} = require('./auth/access_policy.ts') as {
  CLIENT_ROUTE_CAPABILITIES: Record<string, unknown>;
  CAPABILITIES: Record<string, string>;
  PROTECTED_GET_CAPABILITIES: Record<string, unknown>;
  authorize: (principal: Principal, required: string[]) => AuthDecision;
  requiredCapabilities: (input: {
    method: string | undefined;
    pathname: string;
    hasClientToken: boolean;
    hasPrivilegedOverride: boolean;
    query: Record<string, string>;
  }) => string[];
};

const {
  resolvePrincipal,
  resolveSocketPrincipal,
} = require('./auth/access_control.ts') as {
  resolvePrincipal: (req: AppRequest) => Promise<Principal>;
  resolveSocketPrincipal: (socket: RealtimeSocket) => Promise<Principal>;
};

const {
  authSessionRegistry,
  requestNetworkContext,
} = require('./auth/session_registry.ts') as {
  authSessionRegistry: {
    record: (principal: Principal, network: NetworkContext) => SessionRiskDecision;
    approvePending: (principal: Principal, network: NetworkContext) => SessionRiskDecision;
  };
  requestNetworkContext: (req: IncomingMessage) => NetworkContext;
};

process.on('uncaughtException', (err: Error) => {
  console.error('CRITICAL: Uncaught Exception:', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason: unknown, promise: Promise<unknown>) => {
  console.error('CRITICAL: Unhandled Rejection at:', promise, 'reason:', reason);
});

const REPO_ROOT = path.resolve(__dirname, '../..');
const UNIFIED_DASHBOARD_DIST = path.join(REPO_ROOT, 'build', 'dashboard');
const LEGACY_DASHBOARD_DIST = path.join(REPO_ROOT, 'frontend', 'dashboard', 'dist');
const WEB_PUBLIC_ROOT = fs.existsSync(UNIFIED_DASHBOARD_DIST)
  ? UNIFIED_DASHBOARD_DIST
  : LEGACY_DASHBOARD_DIST;
const PORT = Number.parseInt(process.env.SOVEREIGN_WEB_PORT || process.env.PORT || '8787', 10);
const HOST = process.env.SOVEREIGN_WEB_HOST || '127.0.0.1';
const MAX_BODY_BYTES = Number.parseInt(process.env.SOVEREIGN_API_MAX_BODY_BYTES || '1048576', 10);

const CLIENT_TOKEN = process.env.SOVEREIGN_CLIENT_TOKEN || '';
const CONFIGURED_ORIGINS = String(process.env.SOVEREIGN_ALLOWED_ORIGINS || '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const ALLOWED_ORIGINS = [
  `http://${HOST}:${PORT}`,
  `http://localhost:${PORT}`,
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  ...CONFIGURED_ORIGINS,
];

const RATE_LIMITS = new Map<string, { count: number; start: number }>();
const LIMIT_WINDOW_MS = 60000;
const MAX_REQ_PER_WINDOW = 600;

setInterval(() => {
  const now = Date.now();
  for (const [ip, data] of RATE_LIMITS) {
    if (now - data.start > LIMIT_WINDOW_MS) {
      RATE_LIMITS.delete(ip);
    }
  }
}, 5 * 60 * 1000).unref();

const CLIENT_GET_ROUTES = new Set<string>(Object.keys(CLIENT_ROUTE_CAPABILITIES));
const STRICT_CLIENT_GET_ROUTES = new Set<string>([
  '/api/bias',
  '/api/client/status',
]);

const PROTECTED_GET_ROUTES = new Set<string>(Object.keys(PROTECTED_GET_CAPABILITIES));
if (CLIENT_TOKEN) {
  for (const route of CLIENT_GET_ROUTES) PROTECTED_GET_ROUTES.add(route);
}

function isAllowedOrigin(origin: string | undefined): boolean {
  return !origin || ALLOWED_ORIGINS.includes(origin);
}

function setSecurityHeaders(res: ServerResponse, origin: string | undefined): void {
  let authOrigin = '';
  try {
    authOrigin = process.env.SOVEREIGN_SUPABASE_URL
      ? new URL(process.env.SOVEREIGN_SUPABASE_URL).origin
      : '';
  } catch {
    authOrigin = '';
  }
  const connectSources = ["'self'", ...(authOrigin ? [authOrigin] : [])].join(' ');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src ${connectSources};`,
  );
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sovereign-Token, Authorization');
  res.setHeader('Access-Control-Max-Age', '600');
}

async function checkSecurity(req: AppRequest, res: ServerResponse): Promise<boolean> {
  const origin = req.headers.origin;
  if (!isAllowedOrigin(origin)) {
    console.warn(`[SECURITY] Blocked origin: ${origin}`);
    res.writeHead(403);
    res.end('Forbidden: Origin not allowed');
    return false;
  }

  const network = requestNetworkContext(req);
  const ip = network.source_ip || (req.socket && req.socket.remoteAddress) || '127.0.0.1';
  const now = Date.now();
  const userData = RATE_LIMITS.get(ip) || { count: 0, start: now };
  if (now - userData.start > LIMIT_WINDOW_MS) {
    userData.count = 1;
    userData.start = now;
  } else {
    userData.count += 1;
  }
  RATE_LIMITS.set(ip, userData);

  if (userData.count > MAX_REQ_PER_WINDOW) {
    console.warn(`[SECURITY] Rate limit exceeded for IP: ${ip}`);
    res.writeHead(429);
    res.end('Too Many Requests');
    return false;
  }

  if (req.method === 'OPTIONS') {
    setSecurityHeaders(res, origin);
    res.writeHead(204);
    res.end();
    return false;
  }

  let pathname: string;
  let requestUrl: URL;
  try {
    requestUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    pathname = requestUrl.pathname;
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'bad_request' }));
    return false;
  }

  const mcpRequest = isMcpRequest(req);
  if (mcpRequest && process.env.MCP_GATE_TOKEN && !hasValidMcpGateToken(req)) {
    console.warn(`[MCP-GATE] Rejected unverified agent request to: ${pathname}`);
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'MCP agent authentication required' }));
    return false;
  }
  if (mcpRequest && !isMcpAllowed(pathname)) {
    console.warn(`[MCP-GATE] Blocked agent access to: ${pathname}`);
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'MCP agent access not permitted for this route' }));
    return false;
  }

  const privilegedQueryFields = ['input', 'quality_report', 'model_report', 'backtest_report', 'equity'];
  const hasPrivilegedOverride = privilegedQueryFields.some((field) => requestUrl.searchParams.has(field));
  const query = Object.fromEntries(requestUrl.searchParams.entries());
  const required = requiredCapabilities({
    method: req.method,
    pathname,
    hasClientToken: Boolean(CLIENT_TOKEN),
    hasPrivilegedOverride,
    query,
  });
  const principal = await resolvePrincipal(req);
  const decision = authorize(principal, required);
  const sessionDecision =
    req.method === 'POST' && pathname === '/api/auth/session/reauth'
      ? authSessionRegistry.approvePending(principal, network)
      : authSessionRegistry.record(principal, network);
  req.sovereignPrincipal = principal;
  req.sovereignAuthorization = decision;
  req.sovereignNetwork = network;
  req.sovereignSessionRisk = sessionDecision;

  if (!sessionDecision.allowed) {
    console.warn(
      `[SECURITY] ip_reauthentication_required principal=${principal.id || 'anonymous'}` +
        ` risk=${sessionDecision.risk.reason}`,
    );
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'ip_reauthentication_required' }));
    return false;
  }

  if (!decision.allowed) {
    const status = decision.authenticated ? 403 : 401;
    console.warn(
      `[SECURITY] ${decision.reason} from ${ip}` +
        ` principal=${principal.id || 'anonymous'}` +
        ` required=${decision.required.join(',') || 'none'}`,
    );
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: false,
        error: decision.reason,
        required_capabilities: decision.required,
      }),
    );
    return false;
  }

  setSecurityHeaders(res, origin);
  return true;
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  req: AppRequest | null = null,
): void {
  const safe = req && isMcpRequest(req) ? redactDeep(payload) : payload;
  const body = JSON.stringify(safe, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function contentTypeFor(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  switch (extension) {
    case '.css':
      return 'text/css; charset=utf-8';
    case '.js':
      return 'application/javascript; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.html':
    default:
      return 'text/html; charset=utf-8';
  }
}

function serveStatic(_req: AppRequest, res: ServerResponse, url: URL): boolean {
  const requestedPath = url.pathname === '/' ? '/index.html' : url.pathname;
  const normalized = path.normalize(requestedPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(WEB_PUBLIC_ROOT, normalized);
  if (!filePath.startsWith(WEB_PUBLIC_ROOT)) {
    sendJson(res, 403, { ok: false, error: 'forbidden' });
    return true;
  }
  if (!fs.existsSync(filePath)) {
    return false;
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    return false;
  }
  res.writeHead(200, {
    'content-type': contentTypeFor(filePath),
    'cache-control': 'no-store',
  });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

function queryObject(url: URL): Record<string, unknown> {
  return Object.fromEntries(url.searchParams.entries());
}

function handleDataChunk(state: BodyState, chunk: Buffer | string): void {
  state.bytes += chunk.length;
  if (state.bytes > MAX_BODY_BYTES) {
    state.exceeded = true;
    return;
  }
  state.raw += String(chunk);
}

function handleBodyEnd(
  state: BodyState,
  resolve: (value: unknown) => void,
  reject: (reason: Error) => void,
): void {
  if (state.exceeded) {
    const error: HttpError = new Error('request_body_too_large');
    error.statusCode = 413;
    reject(error);
    return;
  }
  try {
    resolve(JSON.parse(state.raw));
  } catch {
    resolve({});
  }
}

async function readBody(req: AppRequest): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const state: BodyState = { raw: '', bytes: 0, exceeded: false };
    req.on('data', (chunk: Buffer | string) => handleDataChunk(state, chunk));
    req.on('end', () => handleBodyEnd(state, resolve, reject));
    req.on('error', reject);
  });
}

function mergeRequestBody(query: Record<string, unknown>, body: unknown): void {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return;
  }
  for (const [key, value] of Object.entries(body)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    query[key] = value;
  }
}

async function handleApi(req: AppRequest, res: ServerResponse, url: URL): Promise<boolean> {
  const query = queryObject(url);
  const isBodyMethod = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH';
  if (isBodyMethod) {
    const body = await readBody(req);
    mergeRequestBody(query, body);
  }
  const route: ApiRouteHandler | undefined = ROUTES[url.pathname];
  if (route) {
    const payload = await route.handle(query, { req, res, url });
    sendJson(res, route.status(payload), payload, req);
    return true;
  }
  return false;
}

const server = http.createServer(async (req: AppRequest, res: ServerResponse) => {
  requestLogger(req, res);
  let url: URL;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'bad_request' }));
    return;
  }

  if (!(await checkSecurity(req, res))) {
    return;
  }

  handleApi(req, res, url)
    .then((handled) => {
      if (handled) {
        return;
      }
      if (serveStatic(req, res, url)) {
        return;
      }
      sendJson(res, 404, { ok: false, error: 'not_found' });
    })
    .catch((error: HttpError) => {
      const statusCode = error.statusCode || 500;
      const message = statusCode >= 500 ? 'internal_server_error' : error.message;
      sendJson(res, statusCode, { ok: false, error: message });
    });
});

let io: SocketServer | null = null;

function validateSocketCorsOrigin(
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void,
): void {
  if (isAllowedOrigin(origin)) {
    callback(null, true);
    return;
  }
  callback(new Error('Origin not allowed by CORS'));
}

async function authenticateSocket(
  socket: RealtimeSocket,
  next: (error?: Error) => void,
): Promise<void> {
  try {
    const principal = await resolveSocketPrincipal(socket);
    const decision = authorize(principal, [CAPABILITIES.STATUS_READ ?? 'status:read']);
    if (!decision.allowed) {
      const error: HttpError = new Error(decision.reason);
      error.data = {
        code: decision.reason,
        required_capabilities: decision.required,
      };
      next(error);
      return;
    }
    const network = requestNetworkContext(socket.request);
    const sessionDecision = authSessionRegistry.record(principal, network);
    if (!sessionDecision.allowed) {
      const error: HttpError = new Error('ip_reauthentication_required');
      error.data = { code: 'ip_reauthentication_required' };
      next(error);
      return;
    }
    socket.data.sovereignPrincipal = principal;
    socket.data.sovereignNetwork = network;
    next();
  } catch {
    const error: HttpError = new Error('authentication_required');
    error.data = { code: 'authentication_required' };
    next(error);
  }
}

try {
  const { Server } = require('socket.io') as {
    Server: new (
      httpServer: http.Server,
      options: {
        cors: { origin: typeof validateSocketCorsOrigin; methods: string[] };
        allowRequest: (
          req: IncomingMessage,
          callback: (err: string | null | undefined, success: boolean) => void,
        ) => void;
      },
    ) => SocketServer;
  };

  io = new Server(server, {
    cors: {
      origin: validateSocketCorsOrigin,
      methods: ['GET', 'POST'],
    },
    allowRequest: (req, callback) => callback(null, isAllowedOrigin(req.headers.origin)),
  });

  io.use(authenticateSocket);

  io.on('connection', (socket) => {
    console.log(`[TELEMETRY] Client connected: ${socket.id}`);
    socket.join('sv:telemetry');
    socket.emit('status', {
      msg: 'Connected to Sovereign Telemetry',
      timestamp: new Date().toISOString(),
    });

    socket.on('disconnect', () => {
      console.log(`[TELEMETRY] Client disconnected: ${socket.id}`);
    });
  });
} catch {
  console.warn('socket.io not installed; realtime socket features disabled');
}

const isDirectEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectEntry) {
  // What: Poll-based file watcher on DEFAULT_SNAPSHOT that broadcasts telemetry updates on change.
  // Does: Registers `fs.watchFile` only when `app.ts` starts as the direct server entrypoint.
  // Why: Running `fs.watchFile` at module import time pins the Node event loop open and hangs library/contract imports.
  if (fs.existsSync(DEFAULT_SNAPSHOT)) {
    fs.watchFile(DEFAULT_SNAPSHOT, { interval: 1000 }, (curr, prev) => {
      if (curr.mtime > prev.mtime && io) {
        console.log('[TELEMETRY] Emitting real-time market data update');
        const universe = backendUniverse({});
        const dataSummary = backendDataSummary({});
        const status = backendStatus({});
        io.to('sv:telemetry').emit('market_data', { universe, dataSummary, status });
      }
    });
  }

  server.listen(PORT, HOST, () => {
    console.log(`Sovereign web API listening on http://${HOST}:${PORT}`);
    if (io) console.log('[TELEMETRY] WebSocket server active');
  });
}

export {
  server,
  io,
  CLIENT_GET_ROUTES,
  DEFAULT_SNAPSHOT,
  PROTECTED_GET_ROUTES,
  STRICT_CLIENT_GET_ROUTES,
  checkSecurity,
};

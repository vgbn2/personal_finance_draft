import type { IncomingMessage } from 'node:http';

const crypto = require('node:crypto') as typeof import('node:crypto');

const BLOCKED_ROUTES = [
  '/api/auth',
  '/api/kill-switch',
  '/api/config',
  '/api/cache/list',
  '/api/database/status',
];

const ALLOWED_ROUTES = [
  '/api/system/status',
  '/api/data/summary',
  '/api/market/monitor',
  '/api/quotes/status',
  '/api/backtest',
  '/api/correlation',
  '/api/indicators',
  '/api/scorecard',
  '/api/universe',
  '/api/analytics',
];

const REDACT_KEYS = /(password|token|secret|credential|api_key|auth|private|seed|vault)/i;

function matchesRoute(pathname: string, route: string): boolean {
  return pathname === route || pathname.startsWith(`${route}/`);
}

function constantTimeEqual(left: unknown, right: unknown): boolean {
  const leftBuffer = Buffer.from(String(left || ''));
  const rightBuffer = Buffer.from(String(right || ''));
  return leftBuffer.length > 0
    && leftBuffer.length === rightBuffer.length
    && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function hasValidMcpGateToken(
  req: { headers?: Record<string, string | string[] | undefined> } | IncomingMessage | null | undefined,
  token = process.env.MCP_GATE_TOKEN || '',
): boolean {
  if (!token || !req || !req.headers) return false;
  return constantTimeEqual(req.headers['x-mcp-token'], token);
}

function isMcpRequest(req: { headers?: Record<string, string | string[] | undefined> } | IncomingMessage | null | undefined): boolean {
  if (!req || !req.headers) return false;
  return hasValidMcpGateToken(req)
    || req.headers['x-mcp-agent'] === '1'
    || req.headers['x-mcp-client'] != null
    || String(req.headers['user-agent'] || '').toLowerCase().includes('mcp-');
}

function isMcpAllowed(pathname = ''): boolean {
  if (BLOCKED_ROUTES.some((route) => matchesRoute(pathname, route))) return false;
  return ALLOWED_ROUTES.some((route) => matchesRoute(pathname, route));
}

function redactDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => redactDeep(entry));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }

  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    output[key] = REDACT_KEYS.test(key) ? '[REDACTED]' : redactDeep(entry);
  }
  return output;
}

module.exports = {
  ALLOWED_ROUTES,
  BLOCKED_ROUTES,
  hasValidMcpGateToken,
  isMcpRequest,
  isMcpAllowed,
  redactDeep,
};

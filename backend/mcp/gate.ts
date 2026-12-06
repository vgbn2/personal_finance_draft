import crypto from 'node:crypto';

export const BLOCKED_ROUTES = [
  '/api/auth',
  '/api/kill-switch',
  '/api/config',
  '/api/cache/list',
  '/api/database/status',
];

// MCP use is intentionally limited to bounded, non-mutating research/data reads.
export const ALLOWED_ROUTES = [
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
type McpRequest = { headers?: Record<string, unknown> } | null | undefined;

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

// Headers are only a compatibility hint that opts a request into stricter MCP policy.
// They never create an authenticated principal or grant any capabilities.
export function isMcpRequest(req: McpRequest): boolean {
  if (!req || !req.headers) return false;
  return hasValidMcpGateToken(req)
    || req.headers['x-mcp-agent'] === '1'
    || req.headers['x-mcp-client'] != null
    || String(req.headers['user-agent'] || '').toLowerCase().includes('mcp-');
}

export function hasValidMcpGateToken(
  req: McpRequest,
  token: string = process.env.MCP_GATE_TOKEN || '',
): boolean {
  if (!token || !req || !req.headers) return false;
  return constantTimeEqual(req.headers['x-mcp-token'], token);
}

export function isMcpAllowed(pathname = ''): boolean {
  if (BLOCKED_ROUTES.some((route) => matchesRoute(pathname, route))) return false;
  return ALLOWED_ROUTES.some((route) => matchesRoute(pathname, route));
}

export function redactDeep(value: unknown): unknown {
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

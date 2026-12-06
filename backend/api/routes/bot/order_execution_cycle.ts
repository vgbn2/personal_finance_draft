import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
import type { IncomingMessage } from 'node:http';

const { botCycle } = require('../../services/cli_executor.ts') as {
  botCycle: (query: Record<string, unknown>) => Record<string, unknown>;
};
const { CAPABILITIES, authorize } = require('../../auth/access_policy.ts') as {
  CAPABILITIES: { LIVE_EXECUTE: string };
  authorize: (principal: unknown, required: string[]) => { allowed: boolean };
};
const { verifyPin } = require('../../../../frontend/cli/lib/auth.ts') as {
  verifyPin: (pin: string, expected: string) => boolean;
};

interface BotCyclePayload {
  ok?: boolean;
  error?: string;
  required_capabilities?: string[];
}

interface RouteContext {
  req?: IncomingMessage & { sovereignPrincipal?: unknown };
  body?: Record<string, unknown>;
}

const __routeExport = {
  path: '/api/bot/cycle',
  status: (payload: BotCyclePayload | null | undefined): number => {
    if (payload && payload.error === 'insufficient_live_execution_capability') return 403;
    if (payload && payload.error && payload.error.startsWith('Unauthorized:')) return 401;
    return payload && payload.ok !== false ? 200 : 503;
  },
  handle: (query: Record<string, unknown> = {}, ctx: RouteContext = {}): BotCyclePayload | Record<string, unknown> => {
    if (ctx.req && ctx.req.method !== 'POST') return { ok: false, error: 'POST only' };
    if (String(query.live || '').toLowerCase() === 'true') {
      const decision = authorize(ctx.req && ctx.req.sovereignPrincipal, [CAPABILITIES.LIVE_EXECUTE]);
      if (!decision.allowed) {
        return {
          ok: false,
          error: 'insufficient_live_execution_capability',
          required_capabilities: [CAPABILITIES.LIVE_EXECUTE],
        };
      }
      const expectedPin = process.env.SOVEREIGN_TRADE_PIN;
      if (expectedPin) {
        const pin = String(query.pin || (ctx.body && ctx.body.pin) || (ctx.req && ctx.req.headers && ctx.req.headers['x-trade-pin']) || '');
        if (!verifyPin(pin, expectedPin)) {
          return { ok: false, error: 'Unauthorized: valid Trade PIN required for live bot cycle execution' };
        }
      }
    }
    return botCycle(query);
  },
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

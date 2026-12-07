import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
import type { IncomingMessage } from 'node:http';

const { backendKillSwitch } = require('../../services/cli_executor.ts') as {
  backendKillSwitch: (command: string) => Record<string, unknown>;
};
const { verifyPin } = require('../../../../frontend/cli/lib/auth.ts') as {
  verifyPin: (pin: string, expected: string) => boolean;
};

interface KillSwitchPayload {
  ok?: boolean;
  error?: string;
}

interface RouteContext {
  req?: IncomingMessage;
  body?: Record<string, unknown>;
}

const __routeExport = {
  path: '/api/kill-switch',
  status: (payload: KillSwitchPayload | null | undefined): number => {
    if (payload && payload.error && payload.error.startsWith('Unauthorized:')) return 401;
    return payload && payload.ok !== false ? 200 : 503;
  },
  handle: (query: Record<string, unknown> = {}, ctx: RouteContext = {}): KillSwitchPayload | Record<string, unknown> => {
    const cmd = String(query.command || 'status').toLowerCase();
    if (cmd !== 'status') {
      if (ctx.req && ctx.req.method !== 'POST') {
        return { ok: false, error: 'POST required for kill switch mutations' };
      }
      const expectedPin = process.env.SOVEREIGN_TRADE_PIN;
      if (expectedPin) {
        const pin = String(query.pin || (ctx.body && ctx.body.pin) || (ctx.req && ctx.req.headers && ctx.req.headers['x-trade-pin']) || '');
        if (!verifyPin(pin, expectedPin)) {
          return { ok: false, error: 'Unauthorized: valid Trade PIN required for kill switch mutations' };
        }
      }
    }
    return backendKillSwitch(String(query.command || 'status'));
  },
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

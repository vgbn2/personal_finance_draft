import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
import type { IncomingMessage } from 'node:http';

const { botSell } = require('../../services/cli_executor.ts') as {
  botSell: (query: Record<string, unknown>) => Record<string, unknown>;
};
const { verifyPin } = require('../../../../frontend/cli/lib/auth.ts') as {
  verifyPin: (pin: string, expected: string) => boolean;
};

interface BotSellPayload {
  ok?: boolean;
  error?: string;
}

interface RouteContext {
  req?: IncomingMessage;
  body?: Record<string, unknown>;
}

const __routeExport = {
  path: '/api/bot/sell',
  status: (payload: BotSellPayload | null | undefined): number => {
    if (payload && payload.error && payload.error.startsWith('Unauthorized:')) return 401;
    return payload && payload.ok !== false ? 200 : 503;
  },
  handle: (query: Record<string, unknown> = {}, ctx: RouteContext = {}): BotSellPayload | Record<string, unknown> => {
    if (ctx.req && ctx.req.method !== 'POST') return { ok: false, error: 'POST only' };
    const expectedPin = process.env.SOVEREIGN_TRADE_PIN;
    if (expectedPin) {
      const pin = String(query.pin || (ctx.body && ctx.body.pin) || (ctx.req && ctx.req.headers && ctx.req.headers['x-trade-pin']) || '');
      if (!verifyPin(pin, expectedPin)) {
        return { ok: false, error: 'Unauthorized: valid Trade PIN required for bot sell execution' };
      }
    }
    return botSell(query);
  },
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

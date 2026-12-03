import { createRequire } from 'node:module';
import type { IncomingMessage } from 'node:http';

const require = createRequire(import.meta.url);
const { getAuthStatus } = require('../../services/supabase_client.ts') as {
  getAuthStatus: (req?: IncomingMessage) => Promise<unknown> | unknown;
};

type StatusPayload = { ok?: boolean; configured?: boolean } | null | undefined;

const authRoute = {
  path: '/api/auth/status',
  status: (payload: StatusPayload): number => {
    if (payload && payload.ok) {
      return 200;
    }
    if (payload && payload.configured) {
      return 401;
    }
    return 503;
  },
  handle: (_query: Record<string, unknown>, context: { req?: IncomingMessage }) =>
    getAuthStatus(context.req),
};

export default authRoute;

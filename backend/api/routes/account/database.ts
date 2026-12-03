import { createRequire } from 'node:module';
import type { IncomingMessage } from 'node:http';

const require = createRequire(import.meta.url);
const { getDatabaseStatus } = require('../../services/supabase_client.js') as {
  getDatabaseStatus: (req?: IncomingMessage) => Promise<unknown> | unknown;
};

type StatusPayload = { ok?: boolean; configured?: boolean } | null | undefined;

const databaseRoute = {
  path: '/api/database/status',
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
    getDatabaseStatus(context.req),
};

export default databaseRoute;

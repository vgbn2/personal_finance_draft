import type { IncomingMessage } from 'node:http';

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
  handle: async (_query: Record<string, unknown>, context: { req?: IncomingMessage }) => {
    const { getDatabaseStatus } = (await import('../../services/supabase_client.ts')) as unknown as {
      getDatabaseStatus: (req?: IncomingMessage) => Promise<unknown> | unknown;
    };
    return getDatabaseStatus(context.req);
  },
};

export default databaseRoute;

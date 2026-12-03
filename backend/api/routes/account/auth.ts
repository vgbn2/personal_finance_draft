import type { IncomingMessage } from 'node:http';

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
  handle: async (_query: Record<string, unknown>, context: { req?: IncomingMessage }) => {
    const { getAuthStatus } = (await import('../../services/supabase_client.ts')) as unknown as {
      getAuthStatus: (req?: IncomingMessage) => Promise<unknown> | unknown;
    };
    return getAuthStatus(context.req);
  },
};

export default authRoute;

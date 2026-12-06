import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { buildCachedBias } = require('../../services/client_snapshot.ts') as {
  buildCachedBias: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface BiasPayload {
  ok?: boolean;
  error_code?: string;
}

const __routeExport = {
  path: '/api/bias',
  status: (payload: BiasPayload | null | undefined): number => {
    if (payload?.error_code === 'invalid_symbol') return 400;
    return payload && payload.ok !== false ? 200 : 503;
  },
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => buildCachedBias(query),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

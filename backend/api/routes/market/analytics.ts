import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { backendStats } = require('../../services/cli_executor.ts') as {
  backendStats: (query: Record<string, unknown>) => { ok?: boolean } & Record<string, unknown>;
};

const __routeExport = {
  path: '/api/analytics',
  status: (payload: { ok?: boolean } | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => {
    const stats = backendStats(query);
    return {
      ok: stats.ok !== false,
      type: 'analytics_summary',
      stats,
    };
  },
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

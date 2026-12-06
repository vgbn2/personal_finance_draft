import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { backendCorrelation } = require('../../services/cli_executor.ts') as {
  backendCorrelation: (query: Record<string, unknown>) => Record<string, unknown>;
};

const __routeExport = {
  path: '/api/correlation',
  status: (payload: { ok?: boolean } | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => backendCorrelation(query),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

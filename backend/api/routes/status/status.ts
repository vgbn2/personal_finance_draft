import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { backendStatus } = require('../../services/cli_executor.ts') as {
  backendStatus: (query?: Record<string, unknown>) => unknown;
};

interface BackendStatusPayload {
  ok?: boolean;
  available?: boolean;
}

const __routeExport = {
  path: '/api/status',
  status: (payload: BackendStatusPayload | null | undefined): number => (
    payload && payload.available !== false && payload.ok !== false ? 200 : 503
  ),
  handle: (query: Record<string, unknown> = {}): unknown => backendStatus(query),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

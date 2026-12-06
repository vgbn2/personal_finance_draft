import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { buildClientStatus } = require('../../services/client_snapshot.ts') as {
  buildClientStatus: (query?: Record<string, unknown>) => unknown;
};

interface StatusPayload {
  ok?: boolean;
}

const __routeExport = {
  path: '/api/client/status',
  status: (payload: StatusPayload | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (query: Record<string, unknown> = {}): unknown => buildClientStatus(query),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

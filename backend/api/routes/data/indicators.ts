import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { backendIndicators } = require('../../services/cli_executor.ts') as {
  backendIndicators: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface AvailabilityPayload {
  available?: boolean;
  ok?: boolean;
}

const __routeExport = {
  path: '/api/indicators',
  status: (payload: AvailabilityPayload | null | undefined): number => (
    payload && payload.available !== false && payload.ok !== false ? 200 : 503
  ),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => backendIndicators(query),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

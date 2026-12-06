import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { backendUniverse } = require('../../services/cli_executor.ts') as {
  backendUniverse: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface AvailabilityPayload {
  available?: boolean;
  ok?: boolean;
}

const __routeExport = {
  status: (payload: AvailabilityPayload | null | undefined): number => (
    payload && payload.available !== false && payload.ok !== false ? 200 : 503
  ),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => backendUniverse(query),
};

export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

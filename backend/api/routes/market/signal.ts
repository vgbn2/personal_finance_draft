import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { signalStatus } = require('../../services/cli_executor.ts') as {
  signalStatus: (query: Record<string, unknown>) => Record<string, unknown>;
};

const __routeExport = {
  path: '/api/signal',
  status: (payload: { ok?: boolean } | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => signalStatus(query),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

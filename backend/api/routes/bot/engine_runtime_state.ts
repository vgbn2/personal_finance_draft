import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { botStatus } = require('../../services/cli_executor.ts') as {
  botStatus: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface StatusPayload {
  ok?: boolean;
}

const __routeExport = {
  path: '/api/bot/status',
  status: (payload: StatusPayload | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => botStatus(query),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

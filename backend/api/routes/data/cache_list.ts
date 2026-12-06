import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { backendCacheList } = require('../../services/cli_executor.ts') as {
  backendCacheList: () => { ok?: boolean } & Record<string, unknown>;
};

const __routeExport = {
  path: '/api/cache/list',
  status: (payload: { ok?: boolean } | null | undefined): number => (payload && payload.ok ? 200 : 500),
  handle: (): Record<string, unknown> => backendCacheList(),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

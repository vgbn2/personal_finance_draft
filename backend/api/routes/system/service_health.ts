import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { buildServiceHealth } = require('../../services/service_health.ts') as {
  buildServiceHealth: () => { ok?: boolean } & Record<string, unknown>;
};

const __routeExport = {
  path: '/api/system/service-health',
  status: (payload: { ok?: boolean } | null | undefined): number => (payload && payload.ok === true ? 200 : 503),
  handle: (): Record<string, unknown> => buildServiceHealth(),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

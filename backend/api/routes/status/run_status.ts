import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { getStatus } = require('../../../services/runtime/run_loop.ts') as {
  getStatus: () => Record<string, unknown>;
};

interface RunStatusPayload {
  ok?: boolean;
}

const __routeExport = {
  path: '/api/run/status',
  status: (payload: RunStatusPayload | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (): { ok: true; loops: Record<string, unknown> } => {
    const loops = getStatus();
    return { ok: true, loops };
  },
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { backendScorecard } = require('../../services/cli_executor.ts') as {
  backendScorecard: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface ScorecardPayload {
  ok?: boolean;
  error_code?: string;
}

const __routeExport = {
  path: '/api/scorecard',
  status: (payload: ScorecardPayload | null | undefined): number => {
    if (payload && payload.ok !== false) return 200;
    return payload && String(payload.error_code || '').startsWith('invalid_') ? 400 : 503;
  },
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => backendScorecard(query),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

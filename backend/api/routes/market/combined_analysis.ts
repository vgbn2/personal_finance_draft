import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { backendCombinedResearch } = require('../../services/cli_executor.ts') as {
  backendCombinedResearch: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface CombinedPayload {
  type?: string;
}

const __routeExport = {
  path: '/api/combined-analysis',
  status: (payload: CombinedPayload | null | undefined): number => (
    payload && payload.type === 'combined_research' ? 200 : 503
  ),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => backendCombinedResearch(query),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

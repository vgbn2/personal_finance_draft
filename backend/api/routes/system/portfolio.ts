import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { backendPortfolio } = require('../../services/cli_executor.ts') as {
  backendPortfolio: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface PortfolioPayload {
  ok?: boolean;
}

const __routeExport = {
  path: '/api/backend/portfolio',
  status: (payload: PortfolioPayload | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => backendPortfolio(query),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

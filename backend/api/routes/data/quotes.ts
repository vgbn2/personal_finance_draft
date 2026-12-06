import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { quoteSources } = require('../../services/cli_executor.ts') as {
  quoteSources: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface QuoteSourcesPayload {
  type?: string;
  available?: boolean;
  ok?: boolean;
}

const __routeExport = {
  path: '/api/quotes/status',
  status: (payload: QuoteSourcesPayload | null | undefined): number => (
    payload && payload.type === 'quote_sources'
      ? 200
      : (payload && payload.available !== false && payload.ok !== false ? 200 : 503)
  ),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => quoteSources(query),
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

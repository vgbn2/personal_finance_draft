const { backendCorrelation } = require('../../services/cli_executor.ts') as {
  backendCorrelation: (query: Record<string, unknown>) => Record<string, unknown>;
};

module.exports = {
  path: '/api/correlation',
  status: (payload: { ok?: boolean } | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => backendCorrelation(query),
};

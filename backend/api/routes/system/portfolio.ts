const { backendPortfolio } = require('../../services/cli_executor.ts') as {
  backendPortfolio: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface PortfolioPayload {
  ok?: boolean;
}

module.exports = {
  path: '/api/backend/portfolio',
  status: (payload: PortfolioPayload | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => backendPortfolio(query),
};

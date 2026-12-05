const { backendIndicators } = require('../../services/cli_executor.ts') as {
  backendIndicators: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface AvailabilityPayload {
  available?: boolean;
  ok?: boolean;
}

module.exports = {
  path: '/api/indicators',
  status: (payload: AvailabilityPayload | null | undefined): number => (
    payload && payload.available !== false && payload.ok !== false ? 200 : 503
  ),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => backendIndicators(query),
};

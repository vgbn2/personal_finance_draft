const { backendDataSummary } = require('../../services/cli_executor.ts') as {
  backendDataSummary: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface AvailabilityPayload {
  available?: boolean;
  ok?: boolean;
}

module.exports = {
  path: '/api/data/summary',
  status: (payload: AvailabilityPayload | null | undefined): number => (
    payload && payload.available !== false && payload.ok !== false ? 200 : 503
  ),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => backendDataSummary(query),
};

const { backendStats } = require('../../services/cli_executor.ts') as {
  backendStats: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface AvailabilityPayload {
  available?: boolean;
  ok?: boolean;
}

module.exports = {
  path: '/api/backend/stats',
  status: (payload: AvailabilityPayload | null | undefined): number => (
    payload && payload.available !== false && payload.ok !== false ? 200 : 503
  ),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => backendStats(query),
};

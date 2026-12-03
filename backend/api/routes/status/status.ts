const { backendStatus } = require('../../services/cli_executor.ts') as {
  backendStatus: (query?: Record<string, unknown>) => unknown;
};

interface BackendStatusPayload {
  ok?: boolean;
  available?: boolean;
}

module.exports = {
  path: '/api/status',
  status: (payload: BackendStatusPayload | null | undefined): number => (
    payload && payload.available !== false && payload.ok !== false ? 200 : 503
  ),
  handle: (query: Record<string, unknown> = {}): unknown => backendStatus(query),
};

const { buildClientStatus } = require('../../services/client_snapshot.ts') as {
  buildClientStatus: (query?: Record<string, unknown>) => unknown;
};

interface StatusPayload {
  ok?: boolean;
}

module.exports = {
  path: '/api/client/status',
  status: (payload: StatusPayload | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (query: Record<string, unknown> = {}): unknown => buildClientStatus(query),
};

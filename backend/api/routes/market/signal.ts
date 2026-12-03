const { signalStatus } = require('../../services/cli_executor.ts') as {
  signalStatus: (query: Record<string, unknown>) => Record<string, unknown>;
};

module.exports = {
  path: '/api/signal',
  status: (payload: { ok?: boolean } | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => signalStatus(query),
};

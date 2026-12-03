const { botStatus } = require('../../services/cli_executor.ts') as {
  botStatus: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface StatusPayload {
  ok?: boolean;
}

module.exports = {
  path: '/api/bot/status',
  status: (payload: StatusPayload | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => botStatus(query),
};

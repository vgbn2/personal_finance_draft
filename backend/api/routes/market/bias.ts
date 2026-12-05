const { buildCachedBias } = require('../../services/client_snapshot.ts') as {
  buildCachedBias: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface BiasPayload {
  ok?: boolean;
  error_code?: string;
}

module.exports = {
  path: '/api/bias',
  status: (payload: BiasPayload | null | undefined): number => {
    if (payload?.error_code === 'invalid_symbol') return 400;
    return payload && payload.ok !== false ? 200 : 503;
  },
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => buildCachedBias(query),
};

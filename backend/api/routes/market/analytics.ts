const { backendStats } = require('../../services/cli_executor.ts') as {
  backendStats: (query: Record<string, unknown>) => { ok?: boolean } & Record<string, unknown>;
};

module.exports = {
  path: '/api/analytics',
  status: (payload: { ok?: boolean } | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => {
    const stats = backendStats(query);
    return {
      ok: stats.ok !== false,
      type: 'analytics_summary',
      stats,
    };
  },
};

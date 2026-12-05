const { backendCacheList } = require('../../services/cli_executor.ts') as {
  backendCacheList: () => { ok?: boolean } & Record<string, unknown>;
};

module.exports = {
  path: '/api/cache/list',
  status: (payload: { ok?: boolean } | null | undefined): number => (payload && payload.ok ? 200 : 500),
  handle: (): Record<string, unknown> => backendCacheList(),
};

const { buildServiceHealth } = require('../../services/service_health.ts') as {
  buildServiceHealth: () => { ok?: boolean } & Record<string, unknown>;
};

module.exports = {
  path: '/api/system/service-health',
  status: (payload: { ok?: boolean } | null | undefined): number => (payload && payload.ok === true ? 200 : 503),
  handle: (): Record<string, unknown> => buildServiceHealth(),
};

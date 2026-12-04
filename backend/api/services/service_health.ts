const { readServiceHeartbeats } = require('../../../shared/lib/runtime/service_heartbeat.ts') as {
  readServiceHeartbeats: (options?: Record<string, unknown>) => Record<string, unknown>;
};

function buildServiceHealth(options: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    type: 'service_health',
    ...readServiceHeartbeats(options),
  };
}

module.exports = { buildServiceHealth };

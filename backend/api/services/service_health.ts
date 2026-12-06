import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { readServiceHeartbeats } = require('../../services/runtime/service_heartbeat.ts') as {
  readServiceHeartbeats: (options?: Record<string, unknown>) => Record<string, unknown>;
};

function buildServiceHealth(options: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    type: 'service_health',
    ...readServiceHeartbeats(options),
  };
}

export { buildServiceHealth };

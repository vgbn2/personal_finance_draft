import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { readServiceHeartbeats } = require('../../../shared/lib/runtime/service_heartbeat.js') as {
  readServiceHeartbeats: (options?: Record<string, unknown>) => Record<string, unknown>;
};

export function buildServiceHealth(options: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    type: 'service_health',
    ...readServiceHeartbeats(options),
  };
}

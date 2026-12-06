import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { systemStatus } = require('../../services/cli_executor.ts') as {
  systemStatus: () => { degraded?: boolean; components: { cache: Record<string, unknown> } & Record<string, unknown> } & Record<string, unknown>;
};
const { cacheStats, isCacheEnabled } = require('../../services/ttl_cache.ts') as {
  cacheStats: () => { ttl_ms: number };
  isCacheEnabled: () => boolean;
};
const { isConfigured } = require('../../services/supabase_client.ts') as {
  isConfigured: () => boolean;
};
const { resolveDeploymentProfile } = require('../../../services/runtime/deployment_profile.ts') as {
  resolveDeploymentProfile: () => { ok?: boolean } & Record<string, unknown>;
};
const { getQuarantineMetrics } = require('../../../data/ingestion/validation/quarantine.ts') as {
  getQuarantineMetrics: () => Record<string, unknown>;
};

const __routeExport = {
  path: '/api/system/status',
  status: (): number => 200,
  handle: (): Record<string, unknown> => {
    const payload = systemStatus();
    const deploymentProfile = resolveDeploymentProfile();
    return {
      ...payload,
      schema_version: 2,
      components: {
        ...payload.components,
        cache: {
          ...payload.components.cache,
          enabled: isCacheEnabled(),
          ttl_ms: cacheStats().ttl_ms,
        },
        database: {
          ok: isConfigured(),
          configured: isConfigured(),
          provider: 'supabase',
        },
        auth: {
          ok: isConfigured(),
          configured: isConfigured(),
          provider: 'supabase',
          access_policy: 'capability-rbac-v1',
        },
        deployment: deploymentProfile,
        quarantine: getQuarantineMetrics(),
      },
      degraded: Boolean(payload.degraded || !isConfigured() || !deploymentProfile.ok),
    };
  },
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

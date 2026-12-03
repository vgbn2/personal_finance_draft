const { systemStatus } = require('../../services/cli_executor');
const { cacheStats, isCacheEnabled } = require('../../services/ttl_cache.ts');
const { isConfigured } = require('../../services/supabase_client.ts');
const {
  resolveDeploymentProfile,
} = require('../../../../shared/lib/settings/deployment_profile.ts');
const {
  getQuarantineMetrics,
} = require('../../../../shared/lib/data/quarantine');

module.exports = {
  path: '/api/system/status',
  status: () => 200,
  handle: () => {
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

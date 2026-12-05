
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const fs = require('node:fs');
const path = require('node:path');
const { REPO_ROOT } = require('../../services/runtime/paths.ts');
const { resolveRuntimePolicy, runtimeProfile } = require('../../services/runtime/runtime_policy.ts');

const CAPABILITIES_PATH = path.join(REPO_ROOT, 'configs', 'system', 'broker_capabilities.json');

function loadBrokerCapabilities() {
  if (!fs.existsSync(CAPABILITIES_PATH)) return {};
  return JSON.parse(fs.readFileSync(CAPABILITIES_PATH, 'utf8'));
}

function getRuntimeMode() {
  return runtimeProfile();
}

function canLiveExecute(broker: string, options: Record<string, unknown> = {}) {
  const capabilities = loadBrokerCapabilities();
  const spec = capabilities[String(broker || '').toLowerCase()];
  if (!spec) {
    return { ok: false, reason: `Unknown broker: ${broker}` };
  }
  const policy = resolveRuntimePolicy({
    ...options,
    broker,
    brokerLiveSupported: Boolean(spec.live),
    requestedLive: true,
    explicitLive: true,
    executionAuthorized: true,
  });
  const reason = policy.can_execute
    ? 'allowed'
    : (
      policy.research_only
        ? `Live execution blocked in ${policy.requested_profile} mode`
        : policy.blocking_reasons.join('; ')
    );
  return {
    ok: policy.can_execute,
    reason,
    mode: policy.requested_profile,
    broker,
    policy,
  };
}

export { CAPABILITIES_PATH, loadBrokerCapabilities, getRuntimeMode, canLiveExecute };

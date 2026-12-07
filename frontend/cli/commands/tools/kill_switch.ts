'use strict';

interface EngineInfo {
  useNative: boolean;
  engine: string;
}

interface KillSwitchResponse {
  ok?: boolean;
  status?: string;
  message?: string;
  error?: string;
  [key: string]: unknown;
}

interface BackendBridge {
  resolveEngineExecution: (command: string, opts?: { silent?: boolean }) => EngineInfo;
  runBackendCommand: (args: string[]) => KillSwitchResponse | null;
}

const bridge = require('../../../../backend/services/runtime/backend_bridge.ts') as BackendBridge;
const { hasFlag, optionValue, printPayload } = require('../../lib/utils.ts') as {
  hasFlag: (args: string[], name: string) => boolean;
  optionValue: (args: string[], name: string, fallback?: string) => string | null;
  printPayload: (payload: Record<string, unknown>, args: string[]) => void;
};

// What: Fail-closed native C++ kill-switch CLI handler.
// Does: Dispatches engage, disengage, and status commands exclusively to C++ sovereign_wealth without any JS lockfile fallback.
// Why: A JS-only lockfile diverges from the authoritative C++ safety gate and can leave live execution unprotected.
async function commandKillSwitch(args: string[] = []): Promise<number> {
  const isJson = hasFlag(args, '--json');
  const action = args[0] || 'status';
  const reason = optionValue(args, '--reason', 'manual_cli_trigger') || 'manual_cli_trigger';

  // What: Exception-safe native engine resolution for kill-switch CLI.
  // Does: Catches fail-closed throws from resolveEngineExecution so --json still emits structured JSON error output.
  // Why: Uncaught resolution errors bypass printPayload and print raw stack traces to stderr instead of valid JSON.
  let engineInfo: EngineInfo = { useNative: false, engine: 'unavailable' };
  let engineError: string | null = null;
  try {
    engineInfo = bridge.resolveEngineExecution('kill-switch', { silent: isJson });
  } catch (err) {
    engineError = err instanceof Error ? err.message : String(err);
  }

  if (!engineInfo.useNative) {
    printPayload({
      type: 'kill_switch_error',
      action,
      error: engineError || 'Native C++ kill-switch engine is required; JavaScript lockfile fallback has been removed.',
      engine: engineInfo.engine,
      ok: false,
    }, args);
    return 1;
  }

  const cppArgs = ['kill-switch', action, '--reason', reason];
  if (isJson) cppArgs.push('--json');
  const res = bridge.runBackendCommand(cppArgs);

  if (!res || res.ok === false) {
    printPayload({
      type: 'kill_switch_error',
      action,
      error: res?.error || 'Native C++ kill-switch command failed',
      engine: engineInfo.engine,
      ok: false,
    }, args);
    return 1;
  }

  if (isJson) {
    console.log(JSON.stringify({ ...res, engine: engineInfo.engine }, null, 2));
  } else {
    console.log(`[KILL SWITCH] Action: ${action} | Status: ${res.status || 'ok'} | Engine: ${engineInfo.engine}`);
    if (res.message) console.log(`  Detail: ${res.message}`);
  }
  return 0;
}

module.exports = {
  commandKillSwitch,
};

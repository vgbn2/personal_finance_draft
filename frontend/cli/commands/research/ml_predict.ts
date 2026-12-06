'use strict';

const path = require('node:path');

interface EngineInfo {
  useNative: boolean;
  engine: string;
}

interface MlPredictResponse {
  ok?: boolean;
  models_evaluated?: number;
  predictions?: unknown[];
  error?: string;
  [key: string]: unknown;
}

interface BackendBridge {
  resolveEngineExecution: (command: string, opts?: { silent?: boolean }) => EngineInfo;
  runBackendCommand: (args: string[]) => MlPredictResponse | null;
}

const bridge = require('../../../../backend/services/runtime/backend_bridge.ts') as BackendBridge;
const { hasFlag, optionValue, printPayload } = require('../../lib/utils.ts') as {
  hasFlag: (args: string[], name: string) => boolean;
  optionValue: (args: string[], name: string, fallback?: string) => string | null;
  printPayload: (payload: Record<string, unknown>, args: string[]) => void;
};
const { STORAGE_DATA_DIR } = require('../../../../backend/services/runtime/paths.ts') as {
  STORAGE_DATA_DIR: string;
};

// What: Fail-closed native C++ ONNX batch inference and parity comparison CLI handler.
// Does: Invokes C++ sovereign_wealth ml predict / ml compare and rejects execution when the native engine is unavailable.
// Why: Returning an empty JS heuristic payload masks missing ONNX runtime builds and silently corrupts research pipelines.
async function commandMlPredict(args: string[] = []): Promise<number> {
  const isJson = hasFlag(args, '--json');
  const action = args[0] === 'compare' ? 'compare' : 'predict';
  const defaultInput = path.join(STORAGE_DATA_DIR, 'cache', 'ml_features.csv');
  const inputFile = optionValue(args, '--input', defaultInput) || defaultInput;

  // What: Exception-safe native engine resolution for ML inference CLI.
  // Does: Catches fail-closed throws from resolveEngineExecution so --json emits structured JSON error output.
  // Why: Uncaught resolution errors bypass printPayload and break automated callers expecting JSON on failure.
  let engineInfo: EngineInfo = { useNative: false, engine: 'unavailable' };
  let engineError: string | null = null;
  try {
    engineInfo = bridge.resolveEngineExecution('ml predict', { silent: isJson });
  } catch (err) {
    engineError = err instanceof Error ? err.message : String(err);
  }

  if (!engineInfo.useNative) {
    printPayload({
      type: 'ml_predict_error',
      action,
      input_file: inputFile,
      error: engineError || 'Native C++ ONNX Runtime engine is required; JavaScript heuristic fallback has been removed.',
      engine: engineInfo.engine,
      ok: false,
    }, args);
    return 1;
  }

  const cppArgs = ['ml', action, '--input', inputFile];
  if (isJson) cppArgs.push('--json');
  const res = bridge.runBackendCommand(cppArgs);

  if (!res || res.ok === false) {
    printPayload({
      type: 'ml_predict_error',
      action,
      input_file: inputFile,
      error: res?.error || 'Native C++ ML inference command failed',
      engine: engineInfo.engine,
      ok: false,
    }, args);
    return 1;
  }

  if (isJson) {
    console.log(JSON.stringify({ ...res, engine: engineInfo.engine }, null, 2));
  } else {
    console.log(`[ML INFERENCE] Action: ${action} | Models evaluated: ${res.models_evaluated || 0} | Engine: ${engineInfo.engine}`);
    if (Array.isArray(res.predictions)) {
      console.log(`  Predictions generated: ${res.predictions.length} rows`);
    }
  }
  return 0;
}

module.exports = {
  commandMlPredict,
};

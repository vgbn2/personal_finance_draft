'use strict';

const defaultBridge = require('../../../../backend/services/runtime/backend_bridge.ts') as RiskBridge;
const { printPayload: defaultPrintPayload } = require('../../lib/utils.ts') as {
  printPayload: (payload: Record<string, unknown>, args: string[]) => void;
};

const NUMBER_REGEX = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

interface RiskValues {
  notional: number;
  equity: number;
  drawdown: number;
  maxDrawdown: number;
  maxConcentration: number;
}

type ParseRiskInputsResult =
  | { ok: true; values: RiskValues; json: boolean }
  | { ok: false; error: string };

interface RiskEngineInfo {
  useNative: boolean;
  engine: string;
}

interface RiskNativeResponse {
  type?: string;
  approved?: boolean;
  exit_code?: number;
  reason?: string;
  error?: string;
  [key: string]: unknown;
}

interface RiskBridge {
  resolveEngineExecution: (command: string, opts?: { silent?: boolean }) => RiskEngineInfo;
  runBackendCommand: (args: string[]) => RiskNativeResponse | null;
}

interface RiskCommandOptions {
  bridge?: RiskBridge;
  printPayload?: (payload: Record<string, unknown>, args: string[]) => void;
  log?: (message: string) => void;
}

function parseStrictNumber(str: string | undefined): number | null {
  if (typeof str !== 'string' || !str.trim()) return null;
  const trimmed = str.trim();
  if (!NUMBER_REGEX.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  return num;
}

function parseRiskInputs(args: string[] = []): ParseRiskInputsResult {
  const seenFlags = new Set<string>();
  let notional = 100;
  let equity = 10000;
  let drawdown = 0.02;
  const envMaxDd = process.env.SOVEREIGN_MAX_DRAWDOWN || process.env.MAX_ALLOWED_DRAWDOWN;
  let maxDrawdown = Number.isFinite(Number(envMaxDd)) && Number(envMaxDd) > 0 ? Number(envMaxDd) : 0.30;
  let maxConcentration = 0.25;
  let json = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === 'check') {
      continue;
    }
    if (arg === '--json') {
      if (seenFlags.has('--json')) {
        return { ok: false, error: 'Duplicate flag: --json' };
      }
      seenFlags.add('--json');
      json = true;
      continue;
    }
    if (arg === '--notional') {
      if (seenFlags.has('--notional')) return { ok: false, error: 'Duplicate flag: --notional' };
      seenFlags.add('--notional');
      const valStr = args[++i];
      const val = parseStrictNumber(valStr);
      if (val === null || val <= 0) return { ok: false, error: 'Invalid --notional: must be a positive number' };
      notional = val;
      continue;
    }
    if (arg === '--equity') {
      if (seenFlags.has('--equity')) return { ok: false, error: 'Duplicate flag: --equity' };
      seenFlags.add('--equity');
      const valStr = args[++i];
      const val = parseStrictNumber(valStr);
      if (val === null || val <= 0) return { ok: false, error: 'Invalid --equity: must be a positive number' };
      equity = val;
      continue;
    }
    if (arg === '--drawdown') {
      if (seenFlags.has('--drawdown')) return { ok: false, error: 'Duplicate flag: --drawdown' };
      seenFlags.add('--drawdown');
      const valStr = args[++i];
      const val = parseStrictNumber(valStr);
      if (val === null || val < 0 || val > 1.0) return { ok: false, error: 'Invalid --drawdown: must be between 0.0 and 1.0' };
      drawdown = val;
      continue;
    }
    if (arg === '--max-drawdown') {
      if (seenFlags.has('--max-drawdown')) return { ok: false, error: 'Duplicate flag: --max-drawdown' };
      seenFlags.add('--max-drawdown');
      const valStr = args[++i];
      const val = parseStrictNumber(valStr);
      if (val === null || val <= 0 || val > 1.0) return { ok: false, error: 'Invalid --max-drawdown: must be between >0.0 and 1.0' };
      maxDrawdown = val;
      continue;
    }
    if (arg === '--max-concentration') {
      if (seenFlags.has('--max-concentration')) return { ok: false, error: 'Duplicate flag: --max-concentration' };
      seenFlags.add('--max-concentration');
      const valStr = args[++i];
      const val = parseStrictNumber(valStr);
      if (val === null || val <= 0 || val > 1.0) return { ok: false, error: 'Invalid --max-concentration: must be between >0.0 and 1.0' };
      maxConcentration = val;
      continue;
    }
    return { ok: false, error: `Unknown or unexpected argument: ${arg}` };
  }

  return {
    ok: true,
    values: {
      notional,
      equity,
      drawdown,
      maxDrawdown,
      maxConcentration,
    },
    json,
  };
}

// What: Fail-closed native C++ pre-trade risk check CLI handler.
// Does: Validates CLI flags, delegates risk evaluation exclusively to C++ sovereign_wealth, and rejects malformed or non-native responses.
// Why: Eliminating the JS fallback prevents silent drift between JS approximations and authoritative C++ risk gates.
async function commandRiskCheck(args: string[] = [], options: RiskCommandOptions = {}): Promise<number> {
  const bridge: RiskBridge = options.bridge || defaultBridge;
  const print = options.printPayload || defaultPrintPayload;
  const log = options.log || console.log;

  const parsed = parseRiskInputs(args);
  if (!parsed.ok) {
    const errorPayload = {
      type: 'risk_input_error',
      error: parsed.error,
      ok: false,
    };
    print(errorPayload, args);
    return 1;
  }

  const { notional, equity, drawdown, maxDrawdown, maxConcentration } = parsed.values;
  const isJson = parsed.json;

  // What: Exception-safe native engine resolution for pre-trade risk check CLI.
  // Does: Catches fail-closed throws from resolveEngineExecution so --json emits structured JSON error output.
  // Why: Uncaught resolution errors bypass printPayload and break machine-readable fail-closed contracts.
  let engineInfo: RiskEngineInfo = { useNative: false, engine: 'unavailable' };
  let engineError: string | null = null;
  try {
    engineInfo = bridge.resolveEngineExecution('risk check', { silent: isJson });
  } catch (err) {
    engineError = err instanceof Error ? err.message : String(err);
  }

  if (!engineInfo.useNative) {
    const errorPayload = {
      type: 'risk_engine_error',
      error: engineError || 'Native C++ risk engine is required; JavaScript computation fallback has been removed.',
      engine: engineInfo.engine,
      ok: false,
    };
    print(errorPayload, args);
    return 1;
  }

  const cppArgs = [
    'risk', 'check',
    '--notional', String(notional),
    '--equity', String(equity),
    '--drawdown', String(drawdown),
    '--max-drawdown', String(maxDrawdown),
    '--max-concentration', String(maxConcentration || 0.25),
  ];
  if (isJson) cppArgs.push('--json');

  const res = bridge.runBackendCommand(cppArgs);
  const isContradiction = !res ||
    res.type !== 'risk_decision' ||
    typeof res.approved !== 'boolean' ||
    (res.approved === true && res.exit_code !== 0) ||
    (res.approved === false && res.exit_code !== 2);

  if (isContradiction) {
    const errorPayload = {
      type: 'risk_engine_error',
      error: res?.error || 'Native risk engine returned invalid protocol response',
      ok: false,
    };
    print(errorPayload, args);
    return 1;
  }

  const payload = {
    ...res,
    ok: true,
    engine: engineInfo.engine,
  };

  if (isJson) {
    print(payload, args);
  } else {
    log(`[RISK CHECK] Result: ${res.approved ? 'PASSED' : 'REJECTED'} | Engine: ${engineInfo.engine}`);
    if (res.reason) log(`  Reason: ${res.reason}`);
  }
  return res.approved ? 0 : 2;
}

module.exports = {
  commandRiskCheck,
  parseRiskInputs,
};

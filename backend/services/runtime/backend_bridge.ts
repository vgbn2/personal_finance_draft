import type { SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns, StdioOptions } from 'node:child_process';
import { findBackendBinary, REPO_ROOT } from './paths.ts';
import { recordComputeEvent } from './compute_trace.ts';
import { buildChildEnvironment } from './environment_manifest.ts';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

export type GatewayEnvironmentSurface = 'gateway_public' | 'gateway_account' | 'execution';
export type McpCliCapability = 'cached_read' | 'account_read' | 'execution';

export interface BackendAvailableOptions {
  allowAutoBuild?: boolean;
}

export interface ResolveEngineOptions extends BackendAvailableOptions {
  silent?: boolean;
}

export interface EngineExecutionInfo {
  engine: 'native_cpp';
  useNative: true;
  binaryPath: string;
}

export interface ExecuteCommandOptions {
  stdio?: StdioOptions;
  replaceEnv?: boolean;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  json?: boolean;
  shell?: boolean;
}

export interface CommandExecutionResult {
  ok: boolean;
  available?: boolean;
  error?: string;
  raw?: string;
  exit_code?: number | null;
  stderr?: string;
  [key: string]: unknown;
}

export interface BuildTradeGatewayLaunchOptions {
  environment?: NodeJS.ProcessEnv;
  profile?: string;
  env?: NodeJS.ProcessEnv;
}

export interface TradeGatewayLaunch {
  command: string;
  args: string[];
  shell: false;
  env: NodeJS.ProcessEnv;
  surface: GatewayEnvironmentSurface;
}

export interface RunGatewayCommandOptions extends ExecuteCommandOptions {
  environment?: NodeJS.ProcessEnv;
  profile?: string;
}

interface CodedError extends Error {
  code?: string;
}

interface EnvironmentManifestModule {
  buildChildEnvironment: (
    sourceEnv: NodeJS.ProcessEnv,
    surface: GatewayEnvironmentSurface,
    options: { profile?: string; overrides?: NodeJS.ProcessEnv },
  ) => NodeJS.ProcessEnv;
}

// buildChildEnvironment is imported at top-level so tsc rewrites .ts -> .js in dist/

const GATEWAY_PUBLIC_POLYMARKET_COMMANDS = new Set<string>([
  'events',
  'history',
  'markets',
  'orderbook',
  'paper-run',
  'price-history',
  'trace',
]);

const GATEWAY_ACCOUNT_POLYMARKET_COMMANDS = new Set<string>([
  'auth-health',
  'balance',
  'collateral-probe',
  'debug',
  'investigate',
  'modes',
  'portfolio',
  'probe',
  'topology',
]);

function environmentClassificationError(command: string): CodedError {
  const error: CodedError = new Error(`environment_surface_unclassified: ${command || 'empty'}`);
  error.code = 'environment_surface_unclassified';
  return error;
}

function nativeCppUnavailableError(commandName: string, reason: string): CodedError {
  const error: CodedError = new Error(
    `Native C++ core engine unavailable (${reason}) for '${commandName}'. JavaScript computation fallback is disabled (fail-closed).`,
  );
  error.code = 'NATIVE_CPP_UNAVAILABLE';
  return error;
}

function isCppDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SOVEREIGN_DISABLE_CPP === '1' || env.SOVEREIGN_DISABLE_CPP === 'true';
}

function classifyGatewayEnvironmentSurface(args: readonly unknown[] = []): GatewayEnvironmentSurface {
  const normalized = args.map((value) => String(value));
  const command = String(normalized[0] ?? '').toLowerCase();
  if (!command) throw environmentClassificationError(command);
  if (command === '--help' || command === '-h' || normalized.includes('--demo')) return 'gateway_public';
  if (command === 'aggregate_portfolio' || command === 'positions' || command === 'order') return 'gateway_account';
  if (command === 'balance') {
    return (normalized.includes('--live') || normalized.includes('--paper-provider')) ? 'gateway_account' : 'gateway_public';
  }
  if (command === 'buy' || command === 'sell' || command === 'bot' || command === 'process') return 'execution';
  if (command !== 'polymarket') throw environmentClassificationError(command);

  const subcommand = String(normalized[1] ?? 'portfolio').toLowerCase();
  if (GATEWAY_PUBLIC_POLYMARKET_COMMANDS.has(subcommand)) return 'gateway_public';
  if (GATEWAY_ACCOUNT_POLYMARKET_COMMANDS.has(subcommand)) return 'gateway_account';
  if (subcommand === 'buy' || subcommand === 'sell' || subcommand === 'derive-creds') return 'execution';
  throw environmentClassificationError(`polymarket ${subcommand}`);
}

function classifyMcpCliCapability(args: readonly unknown[] = []): McpCliCapability {
  const normalized = args.map((value) => String(value).toLowerCase());
  const command = normalized[0] ?? '';
  if (command === 'auto-trade') return 'execution';
  if (command === 'trade') {
    const action = normalized[1] ?? '';
    if (action === 'aggregate_portfolio' || (action === 'balance' && (normalized.includes('--live') || normalized.includes('--paper-provider')))) {
      return 'account_read';
    }
    if (normalized.includes('--live')) return 'execution';
  }
  if (command === 'bot' && normalized.includes('--live')) return 'execution';
  if (command === 'polymarket') {
    const subcommand = normalized[1] ?? 'portfolio';
    if (subcommand === 'derive-creds') return 'execution';
    if (subcommand === 'buy' || subcommand === 'sell') {
      return normalized.includes('--live') ? 'execution' : 'cached_read';
    }
    if (GATEWAY_ACCOUNT_POLYMARKET_COMMANDS.has(subcommand)) return 'account_read';
  }
  return 'cached_read';
}

// What: Fail-closed native C++ backend availability check.
// Does: Returns false when SOVEREIGN_DISABLE_CPP is enabled, otherwise checks findBackendBinary().
// Why: Removes the dead auto-build stub while preserving fail-closed availability semantics and caller options compatibility.
function backendAvailable(_options: BackendAvailableOptions = {}): boolean {
  if (isCppDisabled()) {
    return false;
  }
  return Boolean(findBackendBinary());
}

// Fail-closed C++ engine resolver.
// Verifies SOVEREIGN_DISABLE_CPP and canonical binary discovery via findBackendBinary(), throwing when unavailable.
// Without fail-closed enforcement, missing or disabled C++ binaries silently degrade into divergent JS math paths.
function resolveEngineExecution(
  commandName: string,
  options: ResolveEngineOptions = {},
): EngineExecutionInfo {
  if (isCppDisabled()) {
    throw nativeCppUnavailableError(commandName, 'disabled via SOVEREIGN_DISABLE_CPP');
  }
  if (!backendAvailable(options)) {
    throw nativeCppUnavailableError(commandName, 'binary missing');
  }
  const binaryPath = findBackendBinary();
  if (!binaryPath) {
    throw nativeCppUnavailableError(commandName, 'binary missing');
  }
  return { engine: 'native_cpp', useNative: true, binaryPath };
}

function spawnResultHasFatalError(result: Pick<SpawnSyncReturns<string>, 'error' | 'status'>): boolean {
  return Boolean(result.error) && !Number.isInteger(result.status);
}

// Secret flag redaction filter for subprocess argv.
// Removes every occurrence of a value-taking flag (e.g. --pin) and its paired argument from a copied argv array.
// Without stripping, secrets consumed in-process would leak into OS process tables of spawned children.
function stripFlagValue(args: readonly string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === name) {
      i += 1;
      continue;
    }
    if (arg !== undefined) {
      out.push(arg);
    }
  }
  return out;
}

function executeSovereignCommand(
  command: string,
  args: readonly string[],
  options: ExecuteCommandOptions = {},
): CommandExecutionResult {
  const spawnOptions: SpawnSyncOptionsWithStringEncoding = {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: false,
    stdio: options.stdio ?? 'pipe',
    env: options.replaceEnv === true
      ? { ...(options.env ?? {}) }
      : { ...process.env, ...(options.env ?? {}) },
  };
  if (options.timeout !== undefined) {
    spawnOptions.timeout = options.timeout;
  }

  const safeCommand = String(command).trim();
  const result = spawnSync(safeCommand, [...args], spawnOptions);
  recordComputeEvent({ stage: 'backend_command', command: safeCommand, engine: 'native_cpp', binaryPath: safeCommand, ok: result.status === 0, ...(args[0] !== undefined ? { detail: args[0] } : {}) });

  if (process.argv.includes('--verbose') && result.stderr && options.stdio !== 'inherit') {
    process.stderr.write(result.stderr);
  }

  if (spawnResultHasFatalError(result)) {
    return { ok: false, error: result.error?.message ?? 'spawnSync failed', exit_code: result.status };
  }

  if (options.stdio === 'inherit') {
    return { ok: result.status === 0, exit_code: result.status };
  }

  const raw = (result.stdout || '').trim();
  if (options.json === false) {
    return { ok: result.status === 0, raw, exit_code: result.status, stderr: result.stderr };
  }

  try {
    const firstBrace = raw.indexOf('{');
    const lastBrace = raw.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      const jsonStr = raw.substring(firstBrace, lastBrace + 1);
      const payload = JSON.parse(jsonStr) as Record<string, unknown>;
      return {
        ...payload,
        ok: (result.status === 0) && (payload.ok !== false),
        exit_code: result.status,
      };
    }
    return JSON.parse(raw) as CommandExecutionResult;
  } catch {
    return {
      ok: result.status === 0,
      error: 'Non-JSON output',
      raw: raw.slice(0, 500),
      exit_code: result.status,
      stderr: result.stderr,
    };
  }
}

function buildTradeGatewayLaunch(
  rawArgs: readonly string[] = [],
  options: BuildTradeGatewayLaunchOptions = {},
): TradeGatewayLaunch {
  const args = stripFlagValue(rawArgs, '--pin');
  const surface = classifyGatewayEnvironmentSurface(args);
  const sourceEnvironment = options.environment ?? process.env;
  const gatewaySourceEnvironment: NodeJS.ProcessEnv = { ...sourceEnvironment };
  delete gatewaySourceEnvironment.SOVEREIGN_TRADE_PIN;
  // What: Paper-scoped live credential scrubber in trade gateway launcher.
  // Does: Removes Alpaca Live and Polymarket signing keys from gatewaySourceEnvironment for --paper-provider and polymarket paper-run commands when --live is absent.
  // Why: Without scrubbing live keys, shared gateway_account surfaces under developer/all-in-one profiles expose real-money credentials to non-live paper invocations.
  const isNonLivePaperInvocation = !args.includes('--live')
    && (args.includes('--paper-provider') || (String(args[0] ?? '').toLowerCase() === 'polymarket' && String(args[1] ?? '').toLowerCase() === 'paper-run'));
  if (isNonLivePaperInvocation) {
    for (const liveKey of [
      'ALPACA_LIVE_API_KEY',
      'ALPACA_LIVE_SECRET_KEY',
      'ALPACA_LIVE_BASE_URL',
      'POLYMARKET_PRIVATE_KEY',
      'POLYMARKET_API_KEY',
      'POLYMARKET_API_SECRET',
      'POLYMARKET_API_PASSPHRASE',
    ]) {
      delete gatewaySourceEnvironment[liveKey];
    }
  }
  const nodeOptions = sourceEnvironment.NODE_OPTIONS ?? '';
  const gatewayNodeOptions = nodeOptions.includes('--no-deprecation')
    ? nodeOptions
    : `${nodeOptions} --no-deprecation`.trim();
  const buildOpts: { profile?: string; overrides: NodeJS.ProcessEnv } = {
    overrides: {
      ...(options.env ?? {}),
      NODE_OPTIONS: gatewayNodeOptions,
      SOVEREIGN_SKIP_DOTENV: '1',
      SOVEREIGN_SKIP_LOCAL_ENV: '1',
    },
  };
  if (options.profile !== undefined) {
    buildOpts.profile = options.profile;
  }
  const env = buildChildEnvironment(gatewaySourceEnvironment, surface, buildOpts);
  const gatewayDistPath = path.join(REPO_ROOT, 'backend', 'execution', 'dist', 'index.js');
  const gatewayPath = path.join(REPO_ROOT, 'backend', 'execution', 'src', 'index.ts');
  const gatewayBootstrapPath = path.join(REPO_ROOT, 'frontend', 'cli', 'lib', 'run_trade_gateway.ts');

  if (fs.existsSync(gatewayDistPath)) {
    return {
      command: process.execPath,
      args: [gatewayDistPath, ...args],
      shell: false,
      env,
      surface,
    };
  }

  // What: Direct JS entrypoint resolution for the tsx TypeScript runner.
  // Does: Resolves `tsx/dist/cli.mjs` in root or execution `node_modules` and launches it via `process.execPath` with `shell: false`, falling back to `gatewayBootstrapPath` via `process.execPath`.
  // Why: Eliminates Windows shell-wrapper invocations so trade gateway launches execute directly without a shell interpreter.
  const tsxCliCandidates = [
    path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    path.join(REPO_ROOT, 'backend', 'execution', 'node_modules', 'tsx', 'dist', 'cli.mjs'),
  ];
  const tsxCliPath = tsxCliCandidates.find((candidate) => fs.existsSync(candidate));
  if (tsxCliPath) {
    return {
      command: process.execPath,
      args: [tsxCliPath, gatewayPath, ...args],
      shell: false,
      env,
      surface,
    };
  }

  return {
    command: process.execPath,
    args: [gatewayBootstrapPath, ...args],
    shell: false,
    env,
    surface,
  };
}

function runBackendCommand(
  commandArgs: readonly string[],
  options: ExecuteCommandOptions = {},
): CommandExecutionResult {
  if (isCppDisabled()) {
    return {
      available: false,
      ok: false,
      error: 'Native C++ core engine disabled via SOVEREIGN_DISABLE_CPP (fail-closed)',
    };
  }
  const binary = findBackendBinary();
  if (!binary) {
    return { available: false, ok: false, error: 'C++ backend executable not found (fail-closed)' };
  }
  return executeSovereignCommand(binary, commandArgs, options);
}

function runGatewayCommand(
  gatewayArgs: readonly string[],
  options: RunGatewayCommandOptions = {},
): CommandExecutionResult {
  const launchOpts: BuildTradeGatewayLaunchOptions = {};
  if (options.environment !== undefined) launchOpts.environment = options.environment;
  if (options.profile !== undefined) launchOpts.profile = options.profile;
  if (options.env !== undefined) launchOpts.env = options.env;

  const launch = buildTradeGatewayLaunch(gatewayArgs, launchOpts);
  return executeSovereignCommand(launch.command, launch.args, {
    ...options,
    shell: false,
    env: launch.env,
    replaceEnv: true,
  });
}

export interface BackendBridgeModule {
  isCppDisabled: typeof isCppDisabled;
  backendAvailable: typeof backendAvailable;
  resolveEngineExecution: typeof resolveEngineExecution;
  classifyGatewayEnvironmentSurface: typeof classifyGatewayEnvironmentSurface;
  classifyMcpCliCapability: typeof classifyMcpCliCapability;
  spawnResultHasFatalError: typeof spawnResultHasFatalError;
  stripFlagValue: typeof stripFlagValue;
  buildTradeGatewayLaunch: typeof buildTradeGatewayLaunch;
  runBackendCommand: typeof runBackendCommand;
  runGatewayCommand: typeof runGatewayCommand;
  executeSovereignCommand: typeof executeSovereignCommand;
}

export { isCppDisabled, backendAvailable, resolveEngineExecution, classifyGatewayEnvironmentSurface, classifyMcpCliCapability, spawnResultHasFatalError, stripFlagValue, buildTradeGatewayLaunch, runBackendCommand, runGatewayCommand, executeSovereignCommand };

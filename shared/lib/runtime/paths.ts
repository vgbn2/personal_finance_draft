const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');

export interface FindBackendBinaryOptions {
  repoRoot?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  existsSync?: (targetPath: string) => boolean;
}

type ToolSpecValue = string | string[] | Record<string, unknown>;
type ToolsConfig = Record<string, Record<string, ToolSpecValue>>;

interface ConfigLoaderModule {
  parseYamlRecursive: (lines: string[]) => [ToolsConfig];
}

const { parseYamlRecursive } = require('./config_loader.js') as ConfigLoaderModule;

const REPO_ROOT: string = path.resolve(__dirname, '..', '..', '..');
const STORAGE_DATA_DIR: string = path.join(REPO_ROOT, 'storage', 'data');
const STORAGE_TS_DIR: string = path.join(STORAGE_DATA_DIR, 'ts');
const API_CACHE_DIR: string = path.join(STORAGE_DATA_DIR, 'cache', 'api_responses');

function backendBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'sovereign_wealth.exe' : 'sovereign_wealth';
}

function buildBackendCandidates(
  repoRoot: string = REPO_ROOT,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const binaryName = backendBinaryName(platform);
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  return [
    pathApi.join(repoRoot, 'build', 'core', 'bin', binaryName),
    pathApi.join(repoRoot, 'build', 'core', 'Release', binaryName),
    pathApi.join(repoRoot, 'build', 'core', 'Debug', binaryName),
    pathApi.join(repoRoot, 'build', 'core', binaryName),
    pathApi.join(repoRoot, 'build', 'cpp_core', 'bin', binaryName),
    pathApi.join(repoRoot, 'build', 'cpp_core', 'Release', binaryName),
    pathApi.join(repoRoot, 'build', 'cpp_core', 'Debug', binaryName),
    pathApi.join(repoRoot, 'build', 'cpp_core', binaryName),
    pathApi.join(repoRoot, 'backend', 'cpp_core', 'build', 'Release', binaryName),
    pathApi.join(repoRoot, 'backend', 'cpp_core', 'build', 'Debug', binaryName),
    pathApi.join(repoRoot, 'backend', 'cpp_core', 'build', binaryName),
    pathApi.join(repoRoot, 'build', 'backend', 'cpp_core', 'Release', binaryName),
    pathApi.join(repoRoot, 'build', 'backend', 'cpp_core', 'Debug', binaryName),
    pathApi.join(repoRoot, 'backend', 'cpp_core', 'build', 'manual', binaryName),
    pathApi.join(repoRoot, 'build', 'backend', 'cpp_core', binaryName),
    pathApi.join(repoRoot, 'backend', 'cpp_core', 'src', binaryName),
  ];
}

const BACKEND_CANDIDATES: string[] = buildBackendCandidates();

const CLI_CANDIDATES: string[] = [
  path.join(REPO_ROOT, 'frontend', 'cli', 'sovereign_cli.js'),
];

function findBackendBinary(options: FindBackendBinaryOptions = {}): string | null {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const existsSync = options.existsSync ?? fs.existsSync;

  const overrideBin = env.SOVEREIGN_BACKEND_BIN;
  if (overrideBin && existsSync(overrideBin)) {
    return overrideBin;
  }

  const candidates = repoRoot === REPO_ROOT && platform === process.platform
    ? BACKEND_CANDIDATES
    : buildBackendCandidates(repoRoot, platform);

  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function findNodeCli(): string | null {
  return CLI_CANDIDATES.find((candidate) => fs.existsSync(candidate)) ?? null;
}

function loadToolsConfig(): ToolsConfig {
  const toolsPath = path.join(REPO_ROOT, 'configs', 'system', 'tools.yaml');
  if (!fs.existsSync(toolsPath)) return {};

  const lines = fs.readFileSync(toolsPath, 'utf8').split(/\r?\n/);
  const [config] = parseYamlRecursive(lines);
  return config ?? {};
}

function resolveCandidatePath(candidate: string): string {
  if (candidate === '~') return os.homedir();
  if (candidate.startsWith('~/') || candidate.startsWith('~\\')) {
    return path.join(os.homedir(), candidate.slice(2));
  }
  return candidate;
}

// Shell-injection-hardened PATH lookup for external tool names.
// Validates command names against a strict allowlist before invoking which/where with shell: false.
// Without this guard, untrusted tool config values could trigger arbitrary command execution.
function which(cmd: string): string | null {
  if (!/^[a-zA-Z0-9._-]+$/.test(cmd)) {
    return null;
  }
  try {
    const bin = process.platform === 'win32' ? 'where' : 'which';
    const res = spawnSync(bin, [cmd], { stdio: 'ignore', shell: false });
    return res.status === 0 ? cmd : null;
  } catch {
    return null;
  }
}

function findTool(toolName: string, envVar?: string): string | null {
  if (envVar) {
    const envValue = process.env[envVar];
    if (envValue) {
      const custom = resolveCandidatePath(envValue);
      if (fs.existsSync(custom)) return custom;
    }
  }

  const config = loadToolsConfig();
  const toolSpec = config[toolName];
  if (toolSpec) {
    for (const list of Object.values(toolSpec)) {
      if (Array.isArray(list)) {
        const found = list.find((candidate): candidate is string => {
          if (typeof candidate !== 'string') return false;
          const resolved = resolveCandidatePath(candidate);
          return fs.existsSync(resolved)
            || (!resolved.includes('\\') && !resolved.includes('/') && which(resolved) !== null);
        });
        if (found) return resolveCandidatePath(found);
      } else if (typeof list === 'string') {
        const resolved = resolveCandidatePath(list);
        if (fs.existsSync(resolved)) return resolved;
      }
    }
  }
  return null;
}

const DEFAULT_SNAPSHOT: string = path.join(STORAGE_DATA_DIR, 'cache', 'last_fetch.json');
const DEFAULT_QUALITY_REPORT: string = path.join(STORAGE_DATA_DIR, 'cache', 'data_quality_report.json');
const DEFAULT_FEATURES: string = path.join(STORAGE_DATA_DIR, 'features', 'latest_features.json');
const DEFAULT_MODEL_REPORT: string = path.join(STORAGE_DATA_DIR, 'models', 'latest_model_comparison.json');
const DEFAULT_BACKTEST: string = path.join(STORAGE_DATA_DIR, 'backtests', 'latest_backtest.json');
const DEFAULT_STATE_PATH: string = path.join(REPO_ROOT, 'workspace', 'STATE.md');
const DEFAULT_USER_SETTINGS: string = path.join(STORAGE_DATA_DIR, 'user_settings.json');
const DEFAULT_PORTFOLIO: string = path.join(STORAGE_DATA_DIR, 'portfolio.json');
const DEFAULT_INDICATOR_OPTIMIZATION: string = path.join(
  STORAGE_DATA_DIR,
  'models',
  'latest_indicator_optimization.json',
);

export interface PathsModule {
  REPO_ROOT: string;
  STORAGE_DATA_DIR: string;
  STORAGE_TS_DIR: string;
  API_CACHE_DIR: string;
  DEFAULT_SNAPSHOT: string;
  DEFAULT_QUALITY_REPORT: string;
  DEFAULT_FEATURES: string;
  DEFAULT_MODEL_REPORT: string;
  DEFAULT_BACKTEST: string;
  DEFAULT_STATE_PATH: string;
  DEFAULT_USER_SETTINGS: string;
  DEFAULT_PORTFOLIO: string;
  DEFAULT_INDICATOR_OPTIMIZATION: string;
  backendBinaryName: typeof backendBinaryName;
  buildBackendCandidates: typeof buildBackendCandidates;
  findBackendBinary: typeof findBackendBinary;
  findNodeCli: typeof findNodeCli;
  findTool: typeof findTool;
  BACKEND_CANDIDATES: string[];
  CLI_CANDIDATES: string[];
}

module.exports = {
  REPO_ROOT,
  STORAGE_DATA_DIR,
  STORAGE_TS_DIR,
  API_CACHE_DIR,
  DEFAULT_SNAPSHOT,
  DEFAULT_QUALITY_REPORT,
  DEFAULT_FEATURES,
  DEFAULT_MODEL_REPORT,
  DEFAULT_BACKTEST,
  DEFAULT_STATE_PATH,
  DEFAULT_USER_SETTINGS,
  DEFAULT_PORTFOLIO,
  DEFAULT_INDICATOR_OPTIMIZATION,
  backendBinaryName,
  buildBackendCandidates,
  findBackendBinary,
  findNodeCli,
  findTool,
  BACKEND_CANDIDATES,
  CLI_CANDIDATES,
} satisfies PathsModule;

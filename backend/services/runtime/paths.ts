import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO_ROOT, API_CACHE_DIR } from '../../data/providers/common.ts';
import { parseYamlRecursive } from './config_loader.ts';

export { REPO_ROOT, API_CACHE_DIR };
export const STORAGE_DATA_DIR = path.join(REPO_ROOT, 'storage', 'data');
export const STORAGE_TS_DIR = path.join(STORAGE_DATA_DIR, 'ts');

export function backendBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'sovereign_wealth.exe' : 'sovereign_wealth';
}

export function buildBackendCandidates(repoRoot = REPO_ROOT, platform: NodeJS.Platform = process.platform): string[] {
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
    pathApi.join(repoRoot, 'builds', 'native', binaryName),
  ];
}

export const BACKEND_CANDIDATES = buildBackendCandidates();
export const CLI_CANDIDATES = [
  path.join(REPO_ROOT, 'frontend', 'cli', import.meta.url.endsWith('.ts') ? 'sovereign_cli.ts' : 'sovereign_cli.js'),
  path.join(REPO_ROOT, 'frontend', 'cli', import.meta.url.endsWith('.ts') ? 'main.ts' : 'main.js'),
];

export function findBackendBinary(options: {
  repoRoot?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  existsSync?: (file: string) => boolean;
} = {}): string | null {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const existsSync = options.existsSync || fs.existsSync;
  if (env.SOVEREIGN_BACKEND_BIN && existsSync(env.SOVEREIGN_BACKEND_BIN)) {
    return env.SOVEREIGN_BACKEND_BIN;
  }
  const candidates = repoRoot === REPO_ROOT && platform === process.platform
    ? BACKEND_CANDIDATES
    : buildBackendCandidates(repoRoot, platform);
  return candidates.find(candidate => existsSync(candidate)) || null;
}

export function findNodeCli(): string | null {
  return CLI_CANDIDATES.find(candidate => fs.existsSync(candidate)) || null;
}

function loadToolsConfig(): ReturnType<typeof parseYamlRecursive>[0] {
  const toolsPath = path.join(REPO_ROOT, 'configs', 'system', 'tools.yaml');
  if (!fs.existsSync(toolsPath)) return {};
  const [config] = parseYamlRecursive(fs.readFileSync(toolsPath, 'utf8').split(/\r?\n/));
  return config;
}

function resolveCandidatePath(candidate: string): string {
  if (candidate === '~') return os.homedir();
  if (candidate.startsWith('~/') || candidate.startsWith('~\\')) {
    return path.join(os.homedir(), candidate.slice(2));
  }
  return candidate;
}

function which(command: string): string | null {
  if (typeof command !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(command)) return null;
  try {
    const binary = process.platform === 'win32' ? 'where' : 'which';
    const result = spawnSync(binary, [command], { stdio: 'ignore', shell: false });
    return result.status === 0 ? command : null;
  } catch {
    return null;
  }
}

export function findTool(toolName: string, envVar?: string): string | null {
  if (envVar && process.env[envVar]) {
    const custom = resolveCandidatePath(process.env[envVar]!);
    if (fs.existsSync(custom)) return custom;
  }
  const toolSpec = loadToolsConfig()[toolName];
  if (toolSpec) {
    for (const list of Object.values(toolSpec)) {
      if (Array.isArray(list)) {
        const found = (list as string[]).find(candidate => {
          const resolved = resolveCandidatePath(candidate);
          return fs.existsSync(resolved)
            || (!resolved.includes('\\') && !resolved.includes('/') && which(resolved));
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

export const DEFAULT_SNAPSHOT = path.join(STORAGE_DATA_DIR, 'cache', 'last_fetch.json');
export const DEFAULT_QUALITY_REPORT = path.join(STORAGE_DATA_DIR, 'cache', 'data_quality_report.json');
export const DEFAULT_FEATURES = path.join(STORAGE_DATA_DIR, 'features', 'latest_features.json');
export const DEFAULT_MODEL_REPORT = path.join(STORAGE_DATA_DIR, 'models', 'latest_model_comparison.json');
export const DEFAULT_BACKTEST = path.join(STORAGE_DATA_DIR, 'backtests', 'latest_backtest.json');
export const DEFAULT_STATE_PATH = path.join(REPO_ROOT, 'workspace', 'STATE.md');
export const DEFAULT_USER_SETTINGS = path.join(STORAGE_DATA_DIR, 'user_settings.json');
export const DEFAULT_PORTFOLIO = path.join(STORAGE_DATA_DIR, 'portfolio.json');
export const DEFAULT_INDICATOR_OPTIMIZATION = path.join(STORAGE_DATA_DIR, 'models', 'latest_indicator_optimization.json');
export const DEFAULT_HISTORY = path.join(STORAGE_DATA_DIR, 'cache', 'backtest_history.json');
export const DEFAULT_EQUITIES_HISTORY = path.join(STORAGE_DATA_DIR, 'cache', 'equities', 'backtest_history.json');
export const DEFAULT_KILL_SWITCH_LOCK = path.join(STORAGE_DATA_DIR, 'cache', 'kill_switch.lock');
export const DEFAULT_MODELS_DIR = path.join(REPO_ROOT, 'storage', 'models');
export const DEFAULT_PUBLIC_ARTIFACTS = path.join(STORAGE_DATA_DIR, 'artifacts', 'public');
export const DEFAULT_INDICATOR_MANIFEST = path.join(REPO_ROOT, 'configs', 'system', 'indicator_manifest.yaml');
// What: Canonical path to the market data sources configuration YAML.
// Does: Points runtime consumers to configs/markets/data_sources.yaml after removing the root-level duplicate.
// Why: Prevents split-brain config resolution where CLI/API/tests read different data_sources.yaml files.
export const DEFAULT_DATA_SOURCES_CONFIG = path.join(REPO_ROOT, 'configs', 'markets', 'data_sources.yaml');
export const DEFAULT_TOOLS_CONFIG = path.join(REPO_ROOT, 'configs', 'system', 'tools.yaml');

export const PATHS = {
  repoRoot: REPO_ROOT,
  storageDataDir: STORAGE_DATA_DIR,
  storageTsDir: STORAGE_TS_DIR,
  apiCacheDir: API_CACHE_DIR,
  snapshot: DEFAULT_SNAPSHOT,
  qualityReport: DEFAULT_QUALITY_REPORT,
  features: DEFAULT_FEATURES,
  modelReport: DEFAULT_MODEL_REPORT,
  backtest: DEFAULT_BACKTEST,
  history: DEFAULT_HISTORY,
  equitiesHistory: DEFAULT_EQUITIES_HISTORY,
  killSwitchLock: DEFAULT_KILL_SWITCH_LOCK,
  modelsDir: DEFAULT_MODELS_DIR,
  publicArtifacts: DEFAULT_PUBLIC_ARTIFACTS,
  indicatorManifest: DEFAULT_INDICATOR_MANIFEST,
  dataSourcesConfig: DEFAULT_DATA_SOURCES_CONFIG,
  toolsConfig: DEFAULT_TOOLS_CONFIG,
  userSettings: DEFAULT_USER_SETTINGS,
  portfolio: DEFAULT_PORTFOLIO,
  indicatorOptimization: DEFAULT_INDICATOR_OPTIMIZATION,
  state: DEFAULT_STATE_PATH,
} as const;

// 1. Canonical Unix domain socket path for sv-feedd IPC between feedd and alpaca-paper-bot.
// 2. Resolves SOVEREIGN_FEEDD_SOCKET first, then legacy alias SOVEREIGN_FEEDD_SOCK, falling back to /var/run/sovereign/feedd.sock.
// 3. Prevents TypeScript/Compose socket drift where sv-feedd listens on /var/run/sovereign/feedd.sock while callers guess a different path.
export const DEFAULT_FEEDD_SOCKET_PATH = '/var/run/sovereign/feedd.sock';

export function resolveFeeddSocketPath(env: Record<string, string | undefined> = process.env): string {
  const configured = (env.SOVEREIGN_FEEDD_SOCKET || env.SOVEREIGN_FEEDD_SOCK || '').trim();
  return configured || DEFAULT_FEEDD_SOCKET_PATH;
}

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
  BACKEND_CANDIDATES: readonly string[];
  CLI_CANDIDATES: readonly string[];
}

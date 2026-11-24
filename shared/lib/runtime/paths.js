const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { parseYamlRecursive } = require('./config_loader');

/**
 * PATHS & BINARY DISCOVERY UTILITY
 * Centralizes the logic for finding the REPO_ROOT and key executables.
 */

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const STORAGE_DATA_DIR = path.join(REPO_ROOT, 'storage', 'data');
const STORAGE_TS_DIR = path.join(STORAGE_DATA_DIR, 'ts');
const API_CACHE_DIR = path.join(STORAGE_DATA_DIR, 'cache', 'api_responses');

function backendBinaryName(platform = process.platform) {
    return platform === 'win32' ? 'sovereign_wealth.exe' : 'sovereign_wealth';
}

function buildBackendCandidates(repoRoot = REPO_ROOT, platform = process.platform) {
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

const BACKEND_CANDIDATES = buildBackendCandidates();

const CLI_CANDIDATES = [
    path.join(REPO_ROOT, 'frontend', 'cli-tui', 'sovereign_cli.js'),
];

/**
 * Finds the C++ backend binary.
 * Priority: Env var > Candidates list
 */
function findBackendBinary(options = {}) {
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
    return candidates.find(c => existsSync(c)) || null;
}

/**
 * Finds the Node CLI entrypoint.
 */
function findNodeCli() {
    return CLI_CANDIDATES.find(c => fs.existsSync(c)) || null;
}

/**
 * Loads tool configurations from configs/system/tools.yaml.
 */
function loadToolsConfig() {
    const toolsPath = path.join(REPO_ROOT, 'configs', 'system', 'tools.yaml');
    if (!fs.existsSync(toolsPath)) return {};

    const lines = fs.readFileSync(toolsPath, 'utf8').split(/\r?\n/);
    const [config] = parseYamlRecursive(lines);
    return config;
}

function resolveCandidatePath(c) {
    if (typeof c !== 'string') return c;
    if (c === '~') return os.homedir();
    if (c.startsWith('~/') || c.startsWith('~\\')) {
        return path.join(os.homedir(), c.slice(2));
    }
    return c;
}

/**
 * Finds an external tool by checking candidates in config or environment.
 */
function findTool(toolName, envVar) {
    if (envVar && process.env[envVar]) {
        const custom = resolveCandidatePath(process.env[envVar]);
        if (fs.existsSync(custom)) return custom;
    }

    const config = loadToolsConfig();
    const toolSpec = config[toolName];
    if (toolSpec) {
        // Check all candidate lists/properties
        for (const list of Object.values(toolSpec)) {
            if (Array.isArray(list)) {
                const found = list.find(c => {
                    const resolved = resolveCandidatePath(c);
                    return fs.existsSync(resolved) || (!resolved.includes('\\') && !resolved.includes('/') && which(resolved));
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

/**
 * Simple 'which' check for system paths (hardened against shell injection).
 */
function which(cmd) {
    if (typeof cmd !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(cmd)) {
        return null;
    }
    try {
        const { spawnSync } = require('node:child_process');
        const bin = process.platform === 'win32' ? 'where' : 'which';
        const res = spawnSync(bin, [cmd], { stdio: 'ignore', shell: false });
        return res.status === 0 ? cmd : null;
    } catch {
        return null;
    }
}

// Canonical storage path constants — import these; never recompute them per-file.
const DEFAULT_SNAPSHOT      = path.join(STORAGE_DATA_DIR, 'cache', 'last_fetch.json');
const DEFAULT_QUALITY_REPORT = path.join(STORAGE_DATA_DIR, 'cache', 'data_quality_report.json');
const DEFAULT_HISTORY_CACHE = path.join(STORAGE_DATA_DIR, 'cache', 'backtest_history.json');
const DEFAULT_KILL_SWITCH   = path.join(STORAGE_DATA_DIR, 'cache', 'kill_switch.lock');
const DEFAULT_ANALYTICS_DB  = path.join(STORAGE_DATA_DIR, 'relational', 'analytics.db');
const DEFAULT_STORAGE_TS    = STORAGE_TS_DIR;
const DEFAULT_FEATURES      = path.join(STORAGE_DATA_DIR, 'features', 'latest_features.json');
const DEFAULT_MODEL_REPORT  = path.join(STORAGE_DATA_DIR, 'models', 'latest_model_comparison.json');
const DEFAULT_BACKTEST      = path.join(STORAGE_DATA_DIR, 'backtests', 'latest_backtest.json');
const DEFAULT_STATE_PATH    = path.join(REPO_ROOT, 'workspace', 'STATE.md');
const DEFAULT_USER_SETTINGS = path.join(STORAGE_DATA_DIR, 'user_settings.json');
const DEFAULT_PORTFOLIO     = path.join(STORAGE_DATA_DIR, 'portfolio.json');
const DEFAULT_INDICATOR_OPTIMIZATION = path.join(STORAGE_DATA_DIR, 'models', 'latest_indicator_optimization.json');

module.exports = {
    REPO_ROOT,
    STORAGE_DATA_DIR,
    STORAGE_TS_DIR,
    API_CACHE_DIR,
    DEFAULT_SNAPSHOT,
    DEFAULT_QUALITY_REPORT,
    DEFAULT_HISTORY_CACHE,
    DEFAULT_KILL_SWITCH,
    DEFAULT_ANALYTICS_DB,
    DEFAULT_STORAGE_TS,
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
    CLI_CANDIDATES
};

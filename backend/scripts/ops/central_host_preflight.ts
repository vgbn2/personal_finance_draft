#!/usr/bin/env node
'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const net = require('node:net') as typeof import('node:net');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const { REPO_ROOT } = require('../../services/runtime/paths.ts') as { REPO_ROOT: string };
const { normalizeRole } = require('../../api/auth/access_policy.ts') as {
  normalizeRole: (role: unknown) => string | null;
};
const {
  validateDeploymentProfile,
} = require('../../services/runtime/deployment_profile.ts') as {
  validateDeploymentProfile: (profile: string, opts?: { requireWriter?: boolean }) => { ok: boolean; [key: string]: unknown };
};
const {
  loadEnvironmentManifest,
} = require('../../services/runtime/environment_manifest.ts') as {
  loadEnvironmentManifest: () => {
    entries: readonly { name: string; environment_class: string; sensitivity: string }[];
  };
};

const MIN_API_TOKEN_LENGTH = 24;
const DEFAULT_MIN_FREE_BYTES = 10 * 1024 ** 3;
const MIN_INSTALLED_MEMORY_GIB = 8;
const RECOMMENDED_INSTALLED_MEMORY_GIB = 16;
// Linux reserves a fraction of installed RAM, so an 8 GiB machine commonly
// reports slightly less than 8 GiB through os.totalmem().
const DEFAULT_MIN_DETECTED_MEMORY_BYTES = Math.floor(7.5 * 1024 ** 3);
const SUPPORTED_ARCHITECTURES = ['x64'];
const VALID_IP_CHANGE_POLICIES = ['audit', 'reauth'];
// 1. Manifest-driven list of execution-class secret keys forbidden on central hosts.
// 2. Reads environment_manifest.json at load time so keys such as ALPACA_LIVE_API_KEY, ALPACA_LIVE_SECRET_KEY, Polymarket secrets, and SOVEREIGN_TRADE_PIN are all covered automatically.
// 3. Prevents live broker or wallet credentials from leaking onto central-host deployments when new execution keys are registered in the manifest.
const EXECUTION_ONLY_KEYS: string[] = loadEnvironmentManifest().entries
  .filter((entry) => entry.environment_class === 'execution' && entry.sensitivity === 'secret')
  .map((entry) => entry.name);

export type EnvRecord = Record<string, string | undefined>;
export type SpawnSyncLike = typeof spawnSync;

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function parseEnvFile(envPath: string): Record<string, string> {
  if (!fs.existsSync(envPath)) return {};
  const parsed: Record<string, string> = {};
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const equals = line.indexOf('=');
    if (equals <= 0) continue;
    const key = line.slice(0, equals).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(equals + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    parsed[key] = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r');
  }
  return parsed;
}

function loadCentralEnvironment(baseEnv: EnvRecord = process.env, repoRoot: string = REPO_ROOT): EnvRecord {
  const envPath = path.resolve(baseEnv.SOVEREIGN_ENV_FILE || path.join(repoRoot, '.env.central'));
  return {
    ...parseEnvFile(envPath),
    ...baseEnv,
    SOVEREIGN_ENV_FILE: envPath,
  };
}

function isPrivateBind(value: unknown): boolean {
  const bind = String(value || '').trim().toLowerCase();
  if (bind === 'localhost') return true;
  const family = net.isIP(bind);
  if (family === 6) return bind === '::1' || /^(?:fc|fd)/i.test(bind);
  if (family !== 4) return false;
  const octets = bind.split('.').map(Number);
  const o0 = octets[0] ?? -1;
  const o1 = octets[1] ?? -1;
  if (o0 === 127 || o0 === 10) return true;
  if (o0 === 192 && o1 === 168) return true;
  if (o0 === 172 && o1 >= 16 && o1 <= 31) return true;
  return o0 === 100 && o1 >= 64 && o1 <= 127;
}

function validateAccessRoleConfiguration(env: EnvRecord = process.env) {
  const defaultRole = normalizeRole(env.SOVEREIGN_DEFAULT_USER_ROLE || 'viewer');
  let roleMap: Record<string, unknown> = {};
  let mapValid = true;
  try {
    const parsed = JSON.parse(env.SOVEREIGN_USER_ROLE_MAP || '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      mapValid = false;
    } else {
      roleMap = parsed as Record<string, unknown>;
    }
  } catch {
    mapValid = false;
  }
  const invalidEntries = mapValid
    ? Object.entries(roleMap)
      .filter(([userId, role]) => (
        !userId
        || !normalizeRole(role)
        || normalizeRole(role) === 'service'
      ))
      .map(([userId]) => userId)
    : [];
  return {
    ok: Boolean(defaultRole && defaultRole !== 'service' && mapValid && invalidEntries.length === 0),
    default_role: defaultRole,
    role_map_valid: mapValid,
    role_map_entries: mapValid ? Object.keys(roleMap).length : null,
    invalid_entry_ids: invalidEntries,
  };
}

function validateCentralEnvironment(env: EnvRecord = process.env) {
  const runtimeMode = String(env.SOVEREIGN_RUNTIME_MODE || '').trim();
  const liveTrading = String(env.LIVE_TRADING || '').trim().toLowerCase();
  const executionAuthorized = String(env.SOVEREIGN_EXECUTION_AUTHORIZED || '').trim().toLowerCase();
  const bind = String(env.SOVEREIGN_WEB_BIND || '127.0.0.1').trim();
  const intervalSecs = Number(env.BACKFILL_INTERVAL_SECS || 1800);
  const sessionTracking = String(env.SOVEREIGN_AUTH_SESSION_TRACKING || 'true').trim().toLowerCase();
  const ipChangePolicy = String(env.SOVEREIGN_IP_CHANGE_POLICY || 'audit').trim().toLowerCase();
  const trustProxy = String(env.SOVEREIGN_TRUST_PROXY || 'false').trim().toLowerCase();
  const executionKeysPresent = EXECUTION_ONLY_KEYS.filter((key) => nonEmpty(env[key]));
  const apiToken = nonEmpty(env.SOVEREIGN_API_TOKEN) ? env.SOVEREIGN_API_TOKEN.trim() : '';
  const clientToken = nonEmpty(env.SOVEREIGN_CLIENT_TOKEN) ? env.SOVEREIGN_CLIENT_TOKEN.trim() : '';
  const checks = {
    deployment_profile: validateDeploymentProfile(
      env.SOVEREIGN_DEPLOYMENT_PROFILE || 'central-host',
      { requireWriter: true },
    ),
    access_roles: validateAccessRoleConfiguration(env),
    auth_session_tracking: {
      ok: sessionTracking === 'true',
      enabled: sessionTracking === 'true',
    },
    ip_change_policy: {
      ok: VALID_IP_CHANGE_POLICIES.includes(ipChangePolicy),
      configured: ipChangePolicy,
      allowed: VALID_IP_CHANGE_POLICIES,
    },
    untrusted_forwarded_headers: {
      ok: trustProxy === 'false',
      trust_proxy: trustProxy === 'true',
      reason: trustProxy === 'false'
        ? 'socket_address_authoritative'
        : 'trusted_proxy_not_qualified',
    },
    runtime_mode: {
      ok: runtimeMode === 'cloud-compute',
      expected: 'cloud-compute',
      configured: runtimeMode || null,
    },
    live_trading_disabled: {
      ok: liveTrading === 'false',
      configured: liveTrading || null,
    },
    execution_authorization_disabled: {
      ok: executionAuthorized === '' || executionAuthorized === 'false',
      configured: executionAuthorized || null,
    },
    private_bind: {
      ok: isPrivateBind(bind),
      bind,
    },
    api_token: {
      ok: apiToken.length >= MIN_API_TOKEN_LENGTH,
      present: apiToken.length > 0,
      minimum_length: MIN_API_TOKEN_LENGTH,
    },
    client_token: {
      ok: clientToken.length >= MIN_API_TOKEN_LENGTH && clientToken !== apiToken,
      present: clientToken.length > 0,
      distinct_from_api_token: clientToken.length > 0 && clientToken !== apiToken,
      minimum_length: MIN_API_TOKEN_LENGTH,
    },
    backfill_interval: {
      ok: Number.isInteger(intervalSecs) && intervalSecs >= 60 && intervalSecs <= 86400,
      seconds: Number.isFinite(intervalSecs) ? intervalSecs : null,
      allowed_seconds: [60, 86400],
    },
    no_execution_secrets: {
      ok: executionKeysPresent.length === 0,
      present_keys: executionKeysPresent,
    },
  };
  return {
    ok: Object.values(checks).every((check) => check.ok),
    checks,
  };
}

function commandAvailable(run: SpawnSyncLike, command: string, args: string[]) {
  const result = run(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return {
    ok: result.status === 0,
    exit_code: result.status,
    reason: result.status === 0 ? 'available' : 'unavailable',
  };
}

function gitClean(run: SpawnSyncLike, repoRoot: string) {
  const result = run('git', ['status', '--porcelain', '--untracked-files=all'], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const dirtyEntries = result.status === 0
    ? String(result.stdout || '').split(/\r?\n/).filter(Boolean).length
    : null;
  return {
    ok: result.status === 0 && dirtyEntries === 0,
    exit_code: result.status,
    dirty_entry_count: dirtyEntries,
    reason: result.status !== 0 ? 'git_status_failed' : (dirtyEntries === 0 ? 'clean' : 'dirty'),
  };
}

function diskCheck(targetPath: string, minFreeBytes: number = DEFAULT_MIN_FREE_BYTES) {
  try {
    const stats = fs.statfsSync(targetPath);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    return {
      ok: freeBytes >= minFreeBytes,
      path: targetPath,
      free_bytes: freeBytes,
      minimum_free_bytes: minFreeBytes,
      reason: freeBytes >= minFreeBytes ? 'healthy' : 'free_bytes_below_threshold',
    };
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    return { ok: false, path: targetPath, reason: 'statfs_failed', error: err.message };
  }
}

function memoryCheck(
  totalMemoryBytes: number = os.totalmem(),
  minDetectedBytes: number = DEFAULT_MIN_DETECTED_MEMORY_BYTES,
) {
  const detectedBytes = Number(totalMemoryBytes);
  const ok = Number.isFinite(detectedBytes) && detectedBytes >= minDetectedBytes;
  return {
    ok,
    detected_bytes: Number.isFinite(detectedBytes) ? detectedBytes : null,
    minimum_detected_bytes: minDetectedBytes,
    minimum_installed_gib: MIN_INSTALLED_MEMORY_GIB,
    recommended_installed_gib: RECOMMENDED_INSTALLED_MEMORY_GIB,
    reason: ok ? 'healthy' : 'memory_below_full_universe_floor',
  };
}

function architectureCheck(architecture: string = process.arch) {
  const configured = String(architecture || '').trim();
  const ok = SUPPORTED_ARCHITECTURES.includes(configured);
  return {
    ok,
    architecture: configured || null,
    supported_architectures: SUPPORTED_ARCHITECTURES,
    reason: ok ? 'supported' : 'onnx_runtime_image_architecture_unsupported',
  };
}

function envFileCheck(env: EnvRecord, repoRoot: string) {
  const envPath = path.resolve(env.SOVEREIGN_ENV_FILE || path.join(repoRoot, '.env.central'));
  if (!fs.existsSync(envPath)) return { ok: false, path: envPath, reason: 'missing' };
  const mode = fs.statSync(envPath).mode & 0o777;
  return {
    ok: (mode & 0o077) === 0,
    path: envPath,
    mode: mode.toString(8).padStart(3, '0'),
    reason: (mode & 0o077) === 0 ? 'owner_only' : 'group_or_world_readable',
  };
}

export interface ProbeCentralHostOptions {
  repoRoot?: string;
  env?: EnvRecord;
  run?: SpawnSyncLike;
  architecture?: string;
  totalMemoryBytes?: number;
  minDetectedMemoryBytes?: number;
  minFreeBytes?: number;
}

function probeCentralHost(options: ProbeCentralHostOptions = {}) {
  const repoRoot = path.resolve(options.repoRoot || REPO_ROOT);
  const env = options.env || process.env;
  const run = options.run || spawnSync;
  const storagePath = fs.existsSync(path.join(repoRoot, 'storage'))
    ? path.join(repoRoot, 'storage')
    : repoRoot;
  const composePath = path.join(repoRoot, 'docker-compose.yml');
  const checks = {
    environment: validateCentralEnvironment(env),
    env_file: envFileCheck(env, repoRoot),
    git_clean: gitClean(run, repoRoot),
    docker_compose: commandAvailable(run, 'docker', ['compose', 'version']),
    docker_daemon: commandAvailable(run, 'docker', ['info', '--format', '{{.ServerVersion}}']),
    flock: commandAvailable(run, 'flock', ['--version']),
    curl: commandAvailable(run, 'curl', ['--version']),
    compose_manifest: {
      ok: fs.existsSync(composePath),
      path: composePath,
    },
    architecture: architectureCheck(options.architecture),
    memory: memoryCheck(
      options.totalMemoryBytes,
      options.minDetectedMemoryBytes ?? DEFAULT_MIN_DETECTED_MEMORY_BYTES,
    ),
    disk: diskCheck(storagePath, options.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES),
  };
  return {
    ok: Object.values(checks).every((check) => check.ok),
    type: 'central_host_preflight',
    checked_at: new Date().toISOString(),
    repo_root: repoRoot,
    checks,
  };
}

if (require.main === module) {
  try {
    const result = probeCentralHost({ env: loadCentralEnvironment() });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.ok ? 0 : 1;
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    process.stderr.write(`${JSON.stringify({ ok: false, type: 'central_host_preflight', error: err.message })}\n`);
    process.exitCode = 2;
  }
}

module.exports = {
  DEFAULT_MIN_DETECTED_MEMORY_BYTES,
  DEFAULT_MIN_FREE_BYTES,
  EXECUTION_ONLY_KEYS,
  MIN_API_TOKEN_LENGTH,
  MIN_INSTALLED_MEMORY_GIB,
  RECOMMENDED_INSTALLED_MEMORY_GIB,
  SUPPORTED_ARCHITECTURES,
  VALID_IP_CHANGE_POLICIES,
  architectureCheck,
  diskCheck,
  isPrivateBind,
  loadCentralEnvironment,
  memoryCheck,
  parseEnvFile,
  probeCentralHost,
  validateAccessRoleConfiguration,
  validateCentralEnvironment,
};

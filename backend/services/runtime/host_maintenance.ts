'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');
const { pipeline } = require('node:stream/promises') as typeof import('node:stream/promises');

const { REPO_ROOT, STORAGE_DATA_DIR, STORAGE_TS_DIR } = require('./paths.ts') as {
  REPO_ROOT: string;
  STORAGE_DATA_DIR: string;
  STORAGE_TS_DIR: string;
};

const HOST_BACKUP_MANIFEST_KIND = 'sovereign-host-backup';
const DEFAULT_BACKUP_ROOT = path.join(REPO_ROOT, 'storage', 'backups', 'host');
const DEFAULT_DISK_PATH = STORAGE_DATA_DIR;
const DEFAULT_DAEMON_STATUS = path.join(STORAGE_DATA_DIR, 'cache', 'backfill_daemon_status.json');
const DEFAULT_STATE_FILES = [
  path.join(STORAGE_DATA_DIR, 'portfolio.json'),
  path.join(STORAGE_DATA_DIR, 'user_settings.json'),
  path.join(STORAGE_DATA_DIR, 'run_status.json'),
  path.join(STORAGE_DATA_DIR, 'cache', 'backfill_daemon_status.json'),
  path.join(STORAGE_DATA_DIR, 'cache', 'bot_state.json'),
  path.join(STORAGE_DATA_DIR, 'cache', 'alpaca_bot_state.json'),
];

export interface DiskUsage {
  total_bytes: number;
  free_bytes: number;
  free_percent: number;
}

export interface CheckRootDiskOptions {
  minFreeBytes?: number | undefined;
  minFreePercent?: number | undefined;
  diskUsage?: ((targetPath: string) => DiskUsage) | undefined;
}

export interface RunnerProbeResult {
  ok: boolean;
  reason: string;
  status?: string | null;
  age_seconds?: number | null;
  status_path: string;
}

export interface MemoryPressureBucket {
  avg10: number;
  avg60: number;
  avg300: number;
  total: number;
  total_us: number;
  [key: string]: number;
}

export interface MemoryPressure {
  some: MemoryPressureBucket;
  full?: MemoryPressureBucket;
}

export interface MemoryInfoSummary {
  total_bytes: number;
  available_bytes: number;
  swap_total_bytes?: number;
  swap_free_bytes?: number;
  swap_used_bytes?: number;
}

export type CgroupLimit =
  | { state: 'unlimited'; bytes: null }
  | { state: 'zero' | 'finite'; bytes: number }
  | { state: 'missing'; reason: string };

export interface CgroupMemory {
  current_bytes: number;
  peak_bytes: number | null;
  limit: CgroupLimit;
  events: Record<string, number>;
  swap: {
    current_bytes: number | null;
    limit: CgroupLimit;
  };
}

export interface ResourceScope {
  state: 'unsupported_platform' | 'unavailable' | 'observed';
  reason?: string;
  memory?: MemoryInfoSummary | CgroupMemory;
  pressure?: MemoryPressure;
  classification?: string;
}

export interface ResourceTelemetryOptions {
  procRoot?: string | undefined;
  cgroupRoot?: string | undefined;
  platform?: NodeJS.Platform | string | undefined;
  now?: number | undefined;
}

export interface ResourceTelemetryResult {
  checked_at: string;
  state: 'unsupported_platform' | 'observed' | 'unknown';
  ok: boolean | null;
  policy?: { state: string };
  status?: string;
  coverage?: string;
  reason: string;
  scopes: Record<string, ResourceScope>;
}

export interface ProbeHostOptions {
  now?: number | undefined;
  tsDir?: string | undefined;
  diskPath?: string | undefined;
  statusPath?: string | undefined;
  tsMaxAgeMs?: number | undefined;
  runnerMaxAgeMs?: number | undefined;
  minFreeBytes?: number | undefined;
  minFreePercent?: number | undefined;
  checkRunner?: boolean | undefined;
  platform?: NodeJS.Platform | string | undefined;
  cgroupRoot?: string | undefined;
  procRoot?: string | undefined;
}

export interface BackupEntry {
  path: string;
  createdAt: number;
}

export interface PruneBackupsOptions {
  backupRoot?: string | undefined;
  sourceRoot?: string | null | undefined;
  maxAgeMs?: number | undefined;
  maxCount?: number | undefined;
  preservePaths?: string[] | undefined;
  now?: number | undefined;
  removeBackup?: ((backupPath: string) => void) | undefined;
}

export interface PruneBackupsResult {
  ok: boolean;
  max_age_ms: number | null;
  max_count: number | null;
  eligible_count: number;
  pruned: string[];
  errors: Array<{ path: string; error: string }>;
}

export interface BackupManifestFile {
  path: string;
  bytes: number;
  sha256: string;
}

export interface CreateBackupOptions {
  checkRootDisk?: boolean | undefined;
  checkRootDiskSpace?: ((rootPath: string, options?: CheckRootDiskOptions) => DiskUsage) | undefined;
  rootPath?: string | undefined;
  rootDiskOptions?: CheckRootDiskOptions | undefined;
  repoRoot?: string | undefined;
  backupRoot?: string | undefined;
  retentionMaxAgeMs?: number | undefined;
  retentionMaxCount?: number | undefined;
  retentionRemoveBackup?: ((backupPath: string) => void) | undefined;
  timestamp?: string | undefined;
  sources?: string[] | undefined;
  now?: number | undefined;
}

function readJson<T = Record<string, unknown>>(filePath: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function newestBinInDir(current: string, pending: string[], newest: number | null): number | null {
  let latest = newest;
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    const fullPath = path.join(current, entry.name);
    if (entry.isDirectory()) {
      pending.push(fullPath);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith('.bin')) continue;
    const mtimeMs = fs.statSync(fullPath).mtime.getTime();
    if (latest === null || mtimeMs > latest) latest = mtimeMs;
  }
  return latest;
}

function newestCanonicalBinMtime(root: string): number | null {
  if (!fs.existsSync(root)) return null;
  let newest: number | null = null;
  const pending = [root];
  while (pending.length) {
    const nextDir = pending.pop();
    if (nextDir !== undefined) {
      newest = newestBinInDir(nextDir, pending, newest);
    }
  }
  return newest;
}

function diskUsage(targetPath: string): DiskUsage {
  const stats = fs.statfsSync(targetPath);
  const blockSize = Number(stats.bsize);
  const totalBytes = Number(stats.blocks) * blockSize;
  const freeBytes = Number(stats.bavail) * blockSize;
  return {
    total_bytes: totalBytes,
    free_bytes: freeBytes,
    free_percent: totalBytes > 0 ? (freeBytes / totalBytes) * 100 : 0,
  };
}

const MIN_ROOT_FREE_BYTES = 1024 ** 3; // 1 GiB
const MIN_ROOT_FREE_PERCENT = 5; // 5%

function checkRootDiskSpace(rootPath = '/', options: CheckRootDiskOptions = {}): DiskUsage {
  // Filesystem check: statfs telemetry inspection; fail-closed threshold prevents disk exhaustion
  const minFreeBytes = options.minFreeBytes ?? MIN_ROOT_FREE_BYTES;
  const minFreePercent = options.minFreePercent ?? MIN_ROOT_FREE_PERCENT;
  const inspectDisk = options.diskUsage || diskUsage;
  const usage = inspectDisk(rootPath);
  if (usage.free_bytes < minFreeBytes || usage.free_percent < minFreePercent) {
    const freeMb = Math.round(usage.free_bytes / (1024 ** 2));
    const percentStr = usage.free_percent.toFixed(1);
    const error = new Error(`Root filesystem disk space exhausted: ${freeMb}MB (${percentStr}%) free on ${rootPath}`) as Error & {
      code?: string;
      usage?: DiskUsage;
    };
    error.code = 'ENOSPC';
    error.usage = usage;
    throw error;
  }
  return usage;
}

function probeRunner(statusPath: string, now: number, maxAgeMs: number): RunnerProbeResult {
  const status = readJson<{ updated_at?: string; healthyAt?: string; lastRunAt?: string; status?: string }>(statusPath);
  if (!status) return { ok: false, reason: 'missing_or_invalid_status', status_path: statusPath };

  const updatedAt = Date.parse(status.updated_at || status.healthyAt || status.lastRunAt || '');
  const ageMs = Number.isFinite(updatedAt) ? Math.max(0, now - updatedAt) : null;
  const continuousState = status.status === 'running' || status.status === 'sleeping';
  const fresh = ageMs !== null && ageMs <= maxAgeMs;

  let reason = 'healthy';
  if (!continuousState) reason = `not_continuous:${status.status || 'unknown'}`;
  else if (!fresh) reason = ageMs === null ? 'missing_timestamp' : 'stale_status';

  return {
    ok: continuousState && fresh,
    reason,
    status: status.status || null,
    age_seconds: ageMs === null ? null : Math.round(ageMs / 1000),
    status_path: statusPath,
  };
}

function readMemoryPressure(procRoot: string): MemoryPressure {
  return parseMemoryPressure(fs.readFileSync(path.join(procRoot, 'pressure', 'memory'), 'utf8'));
}

function parseMemoryPressure(contents: string): MemoryPressure {
  const pressure: Partial<MemoryPressure> = {};
  for (const line of contents.trim().split('\n')) {
    const fields = line.trim().split(/\s+/);
    const kind = fields[0];
    if (kind !== 'some' && kind !== 'full') continue;
    const values: Record<string, number> = Object.fromEntries(fields.slice(1).map((field) => {
      const separator = field.indexOf('=');
      return [field.slice(0, separator), Number(field.slice(separator + 1))];
    }));
    if (['avg10', 'avg60', 'avg300', 'total'].some((key) => !Number.isFinite(values[key]))) {
      throw new Error('invalid memory pressure record');
    }
    values.total_us = values.total as number;
    pressure[kind] = values as MemoryPressureBucket;
  }
  if (!pressure.some) throw new Error('memory pressure record missing');
  return pressure as MemoryPressure;
}

function readMemoryInfo(procRoot: string): MemoryInfoSummary {
  const contents = fs.readFileSync(path.join(procRoot, 'meminfo'), 'utf8');
  const values: Record<string, number> = Object.fromEntries(contents.split('\n').flatMap((line) => {
    const match = line.match(/^([A-Za-z_()]+):\s+(\d+)\s+kB$/);
    return match && match[1] !== undefined && match[2] !== undefined
      ? [[match[1], Number(match[2]) * 1024]]
      : [];
  }));
  const memTotal = values.MemTotal;
  const memAvailable = values.MemAvailable;
  if (memTotal === undefined || memAvailable === undefined || !Number.isFinite(memTotal) || !Number.isFinite(memAvailable)) {
    throw new Error('memory totals missing');
  }
  const summary: MemoryInfoSummary = { total_bytes: memTotal, available_bytes: memAvailable };
  // 1. Optional host swap telemetry parser from /proc/meminfo.
  // 2. Populates swap_total_bytes, swap_free_bytes, and swap_used_bytes when SwapTotal/SwapFree exist.
  // 3. Preserves compatibility with minimal fixtures while surfacing host swap saturation (#105).
  const swapTotal = values.SwapTotal;
  const swapFree = values.SwapFree;
  if (swapTotal !== undefined && swapFree !== undefined && Number.isFinite(swapTotal) && Number.isFinite(swapFree)) {
    summary.swap_total_bytes = swapTotal;
    summary.swap_free_bytes = swapFree;
    summary.swap_used_bytes = Math.max(0, swapTotal - swapFree);
  }
  return summary;
}

function readCgroupLimit(directory: string, filename: string, invalidReason: string): CgroupLimit {
  try {
    const value = fs.readFileSync(path.join(directory, filename), 'utf8').trim();
    if (value === 'max') return { state: 'unlimited', bytes: null };
    if (/^\d+$/.test(value)) {
      const bytes = Number(value);
      return bytes === 0 ? { state: 'zero', bytes } : { state: 'finite', bytes };
    }
    return { state: 'missing', reason: invalidReason };
  } catch (error) {
    const errCode = (error as { code?: unknown } | null | undefined)?.code;
    return { state: 'missing', reason: errCode === 'ENOENT' ? 'file_missing' : 'unreadable' };
  }
}

function readCgroupMemory(directory: string): CgroupMemory {
  const current = fs.readFileSync(path.join(directory, 'memory.current'), 'utf8').trim();
  const peakPath = path.join(directory, 'memory.peak');
  const eventsPath = path.join(directory, 'memory.events');
  const eventValues: Record<string, number> = fs.existsSync(eventsPath)
    ? Object.fromEntries(fs.readFileSync(eventsPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => {
      const [name = '', count] = line.trim().split(/\s+/);
      return [name, Number(count)];
    }))
    : {};
  if (!/^\d+$/.test(current) || Object.values(eventValues).some((value) => !Number.isFinite(value))) {
    throw new Error('invalid cgroup memory counters');
  }
  let peak: number | null = null;
  if (fs.existsSync(peakPath)) {
    const value = fs.readFileSync(peakPath, 'utf8').trim();
    if (/^\d+$/.test(value)) peak = Number(value);
  }
  const limit = readCgroupLimit(directory, 'memory.max', 'invalid_memory_max');
  // 1. Cgroup v2 swap counter reader for container/guest memory telemetry.
  // 2. Reads memory.swap.current and memory.swap.max without failing if swap accounting is absent.
  // 3. Required so cgroup swap usage and limits are visible during #105 memory-pressure audits.
  let swapCurrent: number | null = null;
  const swapCurrentPath = path.join(directory, 'memory.swap.current');
  if (fs.existsSync(swapCurrentPath)) {
    const value = fs.readFileSync(swapCurrentPath, 'utf8').trim();
    if (/^\d+$/.test(value)) swapCurrent = Number(value);
  }
  const swapLimit = readCgroupLimit(directory, 'memory.swap.max', 'invalid_memory_swap_max');
  return {
    current_bytes: Number(current),
    peak_bytes: peak,
    limit,
    events: eventValues,
    swap: { current_bytes: swapCurrent, limit: swapLimit },
  };
}

// 1. Container-aware cgroup v2 directory resolver.
// 2. Resolves the unified cgroup path from /proc/self/cgroup and falls back to cgroupRoot when memory.current is mounted directly at the container cgroup root.
// 3. Fixes host_health reporting health_container as unavailable inside cgroup-namespaced Docker/LXC containers where /proc/self/cgroup paths are relative to the host.
function currentCgroupDirectory(cgroupRoot: string, procRoot: string): string {
  const hasRootMemory = fs.existsSync(path.join(cgroupRoot, 'memory.current'));
  let entries: string[] = [];
  try {
    entries = fs.readFileSync(path.join(procRoot, 'self', 'cgroup'), 'utf8').trim().split('\n');
  } catch (error) {
    if (hasRootMemory) return cgroupRoot;
    throw error;
  }
  const unified = entries.find((line) => line.startsWith('0::'));
  if (!unified) {
    if (hasRootMemory) return cgroupRoot;
    throw Object.assign(new Error('unified cgroup path missing'), { code: 'source_unavailable' });
  }
  const relative = path.posix.normalize(unified.slice(3).replace(/^\/+/, ''));
  if (relative === '..' || relative.startsWith('../') || path.posix.isAbsolute(relative)) {
    throw Object.assign(new Error('invalid cgroup path'), { code: 'source_unavailable' });
  }
  const candidate = path.join(cgroupRoot, relative);
  if (fs.existsSync(path.join(candidate, 'memory.current'))) return candidate;
  if (hasRootMemory) return cgroupRoot;
  return candidate;
}

function probeResourceTelemetry(options: ResourceTelemetryOptions = {}): ResourceTelemetryResult {
  const scopes: Record<string, ResourceScope> = {};
  const classifyPressure = (pressure: MemoryPressure): string => {
    const pressured = (['some', 'full'] as const).some((kind) => {
      const bucket = pressure[kind];
      return bucket !== undefined && (bucket.avg10 > 0 || bucket.avg60 > 0 || bucket.avg300 > 0);
    });
    return pressured ? 'psi_nonzero_observed' : 'psi_zero_observed';
  };
  if ((options.platform || process.platform) !== 'linux') {
    return {
      checked_at: new Date(options.now ?? Date.now()).toISOString(),
      state: 'unsupported_platform',
      ok: true,
      reason: 'unsupported_platform',
      scopes: {
        host: { state: 'unsupported_platform' },
        guest: { state: 'unsupported_platform' },
        proc_view: { state: 'unsupported_platform' },
        worker: { state: 'unsupported_platform' },
        health_container: { state: 'unsupported_platform' },
      },
    };
  }
  const readScope = (name: string, root: string): void => {
    if (!root) {
      scopes[name] = { state: 'unavailable', reason: 'source_not_configured' };
      return;
    }
    try {
      const pressure = readMemoryPressure(root);
      scopes[name] = {
        state: 'observed',
        memory: readMemoryInfo(root),
        pressure,
        classification: classifyPressure(pressure),
      };
    } catch (error) {
      const errCode = (error as { code?: unknown } | null | undefined)?.code;
      scopes[name] = {
        state: 'unavailable',
        reason: typeof errCode === 'string' && errCode ? errCode : 'telemetry_unreadable',
      };
    }
  };
  scopes.host = { state: 'unavailable', reason: 'physical_host_not_exposed_to_container' };
  scopes.guest = { state: 'unavailable', reason: 'guest_scope_not_exposed_to_container' };
  readScope('proc_view', options.procRoot || '/proc');
  scopes.worker = { state: 'unavailable', reason: 'worker_scope_not_exposed_to_container' };
  try {
    const directory = currentCgroupDirectory(options.cgroupRoot || '/sys/fs/cgroup', options.procRoot || '/proc');
    const memory = readCgroupMemory(directory);
    const pressurePath = path.join(directory, 'memory.pressure');
    // 1. Optional PSI reader for container cgroup memory telemetry.
    // 2. Parses memory.pressure when present, and degrades classification to psi_unavailable when PSI is absent in container/LXC cgroups.
    // 3. Prevents missing memory.pressure from discarding valid cgroup memory.current/memory.max telemetry and reporting health_container as unavailable.
    if (fs.existsSync(pressurePath)) {
      const pressure = parseMemoryPressure(fs.readFileSync(pressurePath, 'utf8'));
      scopes.health_container = {
        state: 'observed',
        memory,
        pressure,
        classification: classifyPressure(pressure),
      };
    } else {
      scopes.health_container = {
        state: 'observed',
        memory,
        classification: 'psi_unavailable',
      };
    }
  } catch (error) {
    const errCode = (error as { code?: unknown } | null | undefined)?.code;
    scopes.health_container = {
      state: 'unavailable',
      reason: typeof errCode === 'string' && errCode ? errCode : 'telemetry_unreadable',
    };
  }
  const hasIncompleteScope = Object.values(scopes).some((scope) => {
    const limit = scope.memory && 'limit' in scope.memory ? scope.memory.limit : undefined;
    return scope.state !== 'observed' || limit?.state === 'missing';
  });
  const hasPressureScope = Object.values(scopes).some((scope) => scope.pressure?.full);
  const complete = !hasIncompleteScope && hasPressureScope;
  const state = complete ? 'observed' : 'unknown';
  return {
    checked_at: new Date(options.now ?? Date.now()).toISOString(),
    state,
    ok: null,
    policy: { state: 'unset' },
    status: 'unknown',
    coverage: complete ? 'complete_for_exposed_scopes' : 'incomplete',
    reason: complete ? 'resource_policy_unset' : 'resource_scope_incomplete',
    scopes,
  };
}

function probeHost(options: ProbeHostOptions = {}) {
  const now = options.now ?? Date.now();
  const tsDir = options.tsDir || STORAGE_TS_DIR;
  const diskPath = options.diskPath || DEFAULT_DISK_PATH;
  const statusPath = options.statusPath || DEFAULT_DAEMON_STATUS;
  const tsMaxAgeMs = options.tsMaxAgeMs ?? 2 * 60 * 60 * 1000;
  const runnerMaxAgeMs = options.runnerMaxAgeMs ?? 75 * 60 * 1000;
  const minFreeBytes = options.minFreeBytes ?? 10 * 1024 ** 3;
  const minFreePercent = options.minFreePercent ?? 10;
  const newestMtime = newestCanonicalBinMtime(tsDir);
  const tsAgeMs = newestMtime === null ? null : Math.max(0, now - newestMtime);
  const data = {
    ok: newestMtime !== null && tsAgeMs !== null && tsAgeMs <= tsMaxAgeMs,
    reason: newestMtime === null ? 'no_canonical_data' : (tsAgeMs !== null && tsAgeMs <= tsMaxAgeMs ? 'fresh' : 'stale'),
    newest_mtime: newestMtime === null ? null : new Date(newestMtime).toISOString(),
    age_seconds: tsAgeMs === null ? null : Math.round(tsAgeMs / 1000),
    path: tsDir,
  };

  let disk: {
    ok: boolean;
    reason: string;
    path: string;
    total_bytes?: number;
    free_bytes?: number;
    free_percent?: number;
    error?: string;
  };
  try {
    const usage = diskUsage(diskPath);
    disk = {
      ok: usage.free_bytes >= minFreeBytes && usage.free_percent >= minFreePercent,
      reason: usage.free_bytes < minFreeBytes ? 'free_bytes_below_threshold'
        : (usage.free_percent < minFreePercent ? 'free_percent_below_threshold' : 'healthy'),
      ...usage,
      path: diskPath,
    };
  } catch (error) {
    disk = {
      ok: false,
      reason: 'statfs_failed',
      error: error instanceof Error ? error.message : String(error),
      path: diskPath,
    };
  }

  const runner = options.checkRunner === false ? { ok: true, reason: 'disabled' }
    : probeRunner(statusPath, now, runnerMaxAgeMs);
  const resources = probeResourceTelemetry({
    now,
    platform: options.platform,
    cgroupRoot: options.cgroupRoot || process.env.HOST_HEALTH_CGROUP_ROOT || '/sys/fs/cgroup',
    procRoot: options.procRoot || '/proc',
  });
  const checks = {
    canonical_data: data,
    disk,
    runner,
    resource_pressure: {
      ok: resources.ok,
      status: resources.status || resources.state,
      reason: resources.reason || resources.state,
    },
  };
  const checksOk = Object.entries(checks)
    .filter(([name]) => name !== 'resource_pressure')
    .every(([, check]) => check.ok);
  const state = !checksOk ? 'degraded'
    : (checks.resource_pressure.status === 'unknown' ? 'unknown' : 'observed');
  return {
    ok: state === 'observed' && checks.resource_pressure.status !== 'unknown',
    state,
    checked_at: new Date(now).toISOString(),
    checks,
    resources,
  };
}

function safeRelative(repoRoot: string, sourcePath: string): string {
  const relative = path.relative(repoRoot, sourcePath);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Backup source must be inside repository: ${sourcePath}`);
  }
  return relative;
}

function canonicalPath(targetPath: string): string {
  let existing = path.resolve(targetPath);
  const missing: string[] = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    missing.unshift(path.basename(existing));
    existing = parent;
  }
  const canonicalExisting = fs.existsSync(existing) ? fs.realpathSync.native(existing) : existing;
  return path.resolve(canonicalExisting, ...missing);
}

function pathsOverlap(leftPath: string, rightPath: string): boolean {
  const relative = path.relative(leftPath, rightPath);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function validateBackupTopology(backupRoot: string, sources: string[]): void {
  const canonicalBackupRoot = canonicalPath(backupRoot);
  for (const source of sources) {
    const canonicalSource = canonicalPath(source);
    if (pathsOverlap(canonicalBackupRoot, canonicalSource)
      || pathsOverlap(canonicalSource, canonicalBackupRoot)) {
      throw new Error(`Backup destination and source must not overlap: ${backupRoot} <-> ${source}`);
    }
  }
}

function isTransientStagingFile(name: string): boolean {
  // 1. Transient atomic-write and file-lock predicate for host backup enumeration.
  // 2. Excludes *.tmp, *.tmp.*, and *.write.lock staging artifacts from snapshot lists.
  // 3. Prevents ENOENT failures when concurrent backfill writers rename or unlink staging files mid-backup (#108).
  return name.endsWith('.tmp') || name.includes('.tmp.') || name.endsWith('.write.lock');
}

function listFiles(sourcePath: string): string[] {
  if (!fs.existsSync(sourcePath)) return [];
  const stat = fs.lstatSync(sourcePath);
  if (stat.isSymbolicLink()) throw new Error(`Refusing symlink backup source: ${sourcePath}`);
  if (stat.isFile()) return isTransientStagingFile(path.basename(sourcePath)) ? [] : [sourcePath];
  if (!stat.isDirectory()) return [];

  const files: string[] = [];
  for (const entry of fs.readdirSync(sourcePath, { withFileTypes: true })) {
    const child = path.join(sourcePath, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Refusing symlink in backup source: ${child}`);
    if (entry.isDirectory()) files.push(...listFiles(child));
    else if (entry.isFile() && !isTransientStagingFile(entry.name)) files.push(child);
  }
  return files;
}

async function copyAndHash(source: string, destination: string): Promise<{ bytes: number; sha256: string }> {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const hash = crypto.createHash('sha256');
  const input = fs.createReadStream(source);
  input.on('data', (chunk: string | Buffer) => hash.update(chunk));
  await pipeline(input, fs.createWriteStream(destination, { flags: 'wx' }));
  const stat = fs.statSync(destination);
  return { bytes: stat.size, sha256: hash.digest('hex') };
}

function completedBackups(backupRoot: string, sourceRoot?: string | null): BackupEntry[] {
  if (!fs.existsSync(backupRoot)) return [];
  const expectedSourceRoot = sourceRoot ? path.resolve(sourceRoot) : null;
  const backups: BackupEntry[] = [];
  for (const entry of fs.readdirSync(backupRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.endsWith('.tmp')) continue;
    const backupPath = path.join(backupRoot, entry.name);
    const manifest = readJson<{ kind?: string; version?: number; created_at?: string; source_root?: string }>(
      path.join(backupPath, 'manifest.json'),
    );
    const createdAt = Date.parse(manifest?.created_at || '');
    if (manifest?.kind !== HOST_BACKUP_MANIFEST_KIND
      || manifest?.version !== 1
      || !Number.isFinite(createdAt)) continue;
    if (expectedSourceRoot && path.resolve(manifest.source_root || '') !== expectedSourceRoot) continue;
    backups.push({ path: backupPath, createdAt });
  }
  return backups;
}

function validateRetentionPolicy(maxAgeMs: number | undefined, maxCount: number | undefined): void {
  if (maxAgeMs !== undefined && (!Number.isFinite(maxAgeMs) || maxAgeMs < 0)) {
    throw new Error('Backup retention maxAgeMs must be a non-negative number');
  }
  if (maxCount !== undefined && (!Number.isInteger(maxCount) || maxCount < 1)) {
    throw new Error('Backup retention maxCount must be a positive integer');
  }
}

function pruneHostBackups(options: PruneBackupsOptions = {}): PruneBackupsResult {
  const backupRoot = path.resolve(options.backupRoot || DEFAULT_BACKUP_ROOT);
  const sourceRoot = options.sourceRoot ? path.resolve(options.sourceRoot) : null;
  const maxAgeMs = options.maxAgeMs;
  const maxCount = options.maxCount;
  validateRetentionPolicy(maxAgeMs, maxCount);

  const preserved = new Set((options.preservePaths || []).map((item) => path.resolve(item)));
  const now = options.now ?? Date.now();
  const backups = completedBackups(backupRoot, sourceRoot)
    .sort((left, right) => right.createdAt - left.createdAt || right.path.localeCompare(left.path));
  const remove = new Set<string>();
  if (maxAgeMs !== undefined) {
    const cutoff = now - maxAgeMs;
    for (const backup of backups) {
      if (backup.createdAt < cutoff && !preserved.has(backup.path)) remove.add(backup.path);
    }
  }
  if (maxCount !== undefined) {
    const preservedCount = backups.filter((backup) => preserved.has(backup.path)).length;
    const nonPreservedSlots = Math.max(0, maxCount - preservedCount);
    const nonPreserved = backups.filter((backup) => !preserved.has(backup.path));
    for (const backup of nonPreserved.slice(nonPreservedSlots)) {
      remove.add(backup.path);
    }
  }

  const pruned: string[] = [];
  const errors: Array<{ path: string; error: string }> = [];
  const removeBackup = options.removeBackup || ((backupPath: string) => fs.rmSync(backupPath, { recursive: true }));
  for (const backupPath of [...remove].sort()) {
    try {
      removeBackup(backupPath);
      pruned.push(backupPath);
    } catch (error) {
      errors.push({ path: backupPath, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return {
    ok: errors.length === 0,
    max_age_ms: maxAgeMs ?? null,
    max_count: maxCount ?? null,
    eligible_count: backups.length,
    pruned,
    errors,
  };
}

// 1. Safe repo-relative failure annotation for backup file copy errors.
// 2. Attaches normalized repo-relative path without exposing host mount prefixes or secrets.
// 3. Eliminates opaque ENOENT diagnostics when a non-staging file disappears mid-backup (#108).
async function copyBackupEntry(repoRoot: string, stagingDir: string, source: string): Promise<BackupManifestFile> {
  const relative = safeRelative(repoRoot, source);
  const normalizedRelative = relative.split(path.sep).join('/');
  try {
    const result = await copyAndHash(source, path.join(stagingDir, relative));
    return { path: normalizedRelative, ...result };
  } catch (copyError) {
    (copyError as { relativePath?: string }).relativePath = normalizedRelative;
    throw copyError;
  }
}

function cleanupBackupStaging(stagingDir: string, error: unknown): void {
  const errObj = error as { cleanupError?: string; stagingPath?: string | null };
  try {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  } catch (cleanupError) {
    errObj.cleanupError = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
  }
  errObj.stagingPath = fs.existsSync(stagingDir) ? stagingDir : null;
}

async function createHostBackup(options: CreateBackupOptions = {}) {
  if (options.checkRootDisk !== false) {
    (options.checkRootDiskSpace || checkRootDiskSpace)(options.rootPath || '/', options.rootDiskOptions);
  }
  const repoRoot = path.resolve(options.repoRoot || REPO_ROOT);
  const backupRoot = path.resolve(options.backupRoot || DEFAULT_BACKUP_ROOT);
  validateRetentionPolicy(options.retentionMaxAgeMs, options.retentionMaxCount);
  const timestamp = options.timestamp || new Date().toISOString().replace(/[:.]/g, '-');
  const finalDir = path.join(backupRoot, timestamp);
  const stagingDir = `${finalDir}.${process.pid}.tmp`;
  if (fs.existsSync(finalDir) || fs.existsSync(stagingDir)) {
    throw new Error(`Backup destination already exists: ${finalDir}`);
  }

  const sources = options.sources || [
    path.join(repoRoot, 'storage', 'data', 'ts'),
    path.join(repoRoot, 'configs'),
    path.join(repoRoot, 'config'),
    ...DEFAULT_STATE_FILES.map((file) => path.join(repoRoot, path.relative(REPO_ROOT, file))),
  ];
  validateBackupTopology(backupRoot, sources.map((source) => path.resolve(source)));
  const uniqueFiles = [...new Set(sources.flatMap((source) => listFiles(path.resolve(source))))].sort();
  fs.mkdirSync(stagingDir, { recursive: true });

  const manifestFiles: BackupManifestFile[] = [];
  try {
    for (const source of uniqueFiles) {
      manifestFiles.push(await copyBackupEntry(repoRoot, stagingDir, source));
    }
    const manifest = {
      kind: HOST_BACKUP_MANIFEST_KIND,
      version: 1,
      created_at: new Date(options.now ?? Date.now()).toISOString(),
      source_root: repoRoot,
      file_count: manifestFiles.length,
      total_bytes: manifestFiles.reduce((sum, file) => sum + file.bytes, 0),
      files: manifestFiles,
    };
    fs.writeFileSync(path.join(stagingDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
    fs.renameSync(stagingDir, finalDir);
    const retention = pruneHostBackups({
      backupRoot,
      sourceRoot: repoRoot,
      now: options.now,
      maxAgeMs: options.retentionMaxAgeMs,
      maxCount: options.retentionMaxCount,
      preservePaths: [finalDir],
      removeBackup: options.retentionRemoveBackup,
    });
    return { ok: retention.ok, backup_ok: true, backup_path: finalDir, retention, ...manifest };
  } catch (error) {
    cleanupBackupStaging(stagingDir, error);
    throw error;
  }
}

export { HOST_BACKUP_MANIFEST_KIND, DEFAULT_BACKUP_ROOT, DEFAULT_DISK_PATH, DEFAULT_DAEMON_STATUS, DEFAULT_STATE_FILES, MIN_ROOT_FREE_BYTES, MIN_ROOT_FREE_PERCENT, checkRootDiskSpace, newestCanonicalBinMtime, diskUsage, probeRunner, probeResourceTelemetry, probeHost, completedBackups, pruneHostBackups, createHostBackup };

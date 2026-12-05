
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const DEFAULT_LOCK_TIMEOUT_MS = 30_000;
const DEFAULT_LOCK_RETRY_MS = 25;
const DEFAULT_LOCK_STALE_MS = 5 * 60_000;
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

export interface FileLockHandle {
  path: string;
  token: string;
  acquired_at_ms: number;
}

export interface FileLockOptions {
  timeoutMs?: number;
  retryMs?: number;
  staleMs?: number;
}

function positiveInteger(value: unknown, fallback: number): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function readLockOwner(lockPath: string): { version?: number; token?: string; pid?: number; created_at?: string } | null {
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { version?: number; token?: string; pid?: number; created_at?: string };
  } catch {
    return null;
  }
}

function sleepSync(delayMs: number): void {
  Atomics.wait(SLEEP_BUFFER, 0, 0, delayMs);
}

function staleLockCanBeRemoved(lockPath: string, staleMs: number, now: number): boolean {
  try {
    const before = fs.statSync(lockPath);
    if (now - before.mtimeMs < staleMs) return false;
    const after = fs.statSync(lockPath);
    if (before.dev !== after.dev || before.ino !== after.ino || before.mtimeMs !== after.mtimeMs) {
      return false;
    }
    fs.unlinkSync(lockPath);
    return true;
  } catch (error) {
    return (error as { code?: string } | null)?.code === 'ENOENT';
  }
}

function acquireFileLockSync(lockPath: string, options: FileLockOptions = {}): FileLockHandle {
  const resolvedPath = path.resolve(lockPath);
  const timeoutMs = positiveInteger(options.timeoutMs, DEFAULT_LOCK_TIMEOUT_MS);
  const retryMs = positiveInteger(options.retryMs, DEFAULT_LOCK_RETRY_MS);
  const staleMs = positiveInteger(options.staleMs, DEFAULT_LOCK_STALE_MS);
  const token = crypto.randomUUID();
  const startedAt = Date.now();
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });

  for (;;) {
    let fd: number | undefined;
    try {
      fd = fs.openSync(resolvedPath, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify({
        version: 1,
        token,
        pid: process.pid,
        created_at: new Date().toISOString(),
      }), 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      return { path: resolvedPath, token, acquired_at_ms: Date.now() };
    } catch (error) {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch { /* best effort */ }
      }
      if ((error as { code?: string } | null)?.code !== 'EEXIST') throw error;

      const now = Date.now();
      if (staleLockCanBeRemoved(resolvedPath, staleMs, now)) continue;
      if (now - startedAt >= timeoutMs) {
        const lockError = new Error(`Timed out waiting for file lock: ${resolvedPath}`) as Error & {
          code?: string;
          lock_path?: string;
          owner?: ReturnType<typeof readLockOwner>;
        };
        lockError.code = 'ELOCKED';
        lockError.lock_path = resolvedPath;
        lockError.owner = readLockOwner(resolvedPath);
        throw lockError;
      }
      sleepSync(Math.min(retryMs, Math.max(1, timeoutMs - (now - startedAt))));
    }
  }
}

function refreshFileLockSync(handle: FileLockHandle | null | undefined): boolean {
  if (!handle || !handle.path || !handle.token) return false;
  const owner = readLockOwner(handle.path);
  if (!owner || owner.token !== handle.token) return false;
  const now = new Date();
  fs.utimesSync(handle.path, now, now);
  return true;
}

function releaseFileLockSync(handle: FileLockHandle | null | undefined): boolean {
  if (!handle || !handle.path || !handle.token) return false;
  try {
    const owner = readLockOwner(handle.path);
    if (!owner || owner.token !== handle.token) return false;
    fs.unlinkSync(handle.path);
    return true;
  } catch (error) {
    if ((error as { code?: string } | null)?.code === 'ENOENT') return false;
    throw error;
  }
}

function withFileLockSync<T>(lockPath: string, fn: (handle: FileLockHandle) => T, options: FileLockOptions = {}): T {
  const handle = acquireFileLockSync(lockPath, options);
  try {
    return fn(handle);
  } finally {
    releaseFileLockSync(handle);
  }
}

export { DEFAULT_LOCK_RETRY_MS, DEFAULT_LOCK_STALE_MS, DEFAULT_LOCK_TIMEOUT_MS, acquireFileLockSync, readLockOwner, refreshFileLockSync, releaseFileLockSync, withFileLockSync };

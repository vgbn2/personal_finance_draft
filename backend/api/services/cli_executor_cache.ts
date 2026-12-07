import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
import { fileURLToPath as __fileURLToPath } from 'node:url';
import { dirname as __dirnameFn } from 'node:path';
const __dirname = __dirnameFn(__fileURLToPath(import.meta.url));
const path = require('node:path') as typeof import('node:path');
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const { Worker } = require('node:worker_threads') as typeof import('node:worker_threads');

const {
  findBackendBinary,
  findNodeCli,
  REPO_ROOT,
  BACKEND_CANDIDATES,
  CLI_CANDIDATES,
} = require('../../services/runtime/paths.ts') as {
  findBackendBinary: () => string | null;
  findNodeCli: () => string | null;
  REPO_ROOT: string;
  BACKEND_CANDIDATES: string[];
  CLI_CANDIDATES: string[];
};

interface CacheEntry<T> {
  timestamp: number;
  payload: T;
}

interface ScorecardCacheEntry {
  timestamp: number;
  promise: Promise<Record<string, unknown>>;
}

export type ExecutorPayload = Record<string, unknown>;

const MEMORY_CACHE = new Map<string, CacheEntry<ExecutorPayload>>();
const MEMORY_CACHE_TTL_MS = 5000; // 5 seconds cache for dashboard snappiness
const SCORECARD_CACHE = new Map<string, ScorecardCacheEntry>();
const SCORECARD_CACHE_TTL_MS = 30000;
const SCORECARD_CACHE_MAX_ENTRIES = 32;

function stableKey(key: unknown): string {
  if (typeof key === 'string') return key;
  if (key && typeof key === 'object') {
    try {
      const record = key as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      const obj: Record<string, unknown> = {};
      for (const k of keys) obj[k] = record[k];
      return JSON.stringify(obj);
    } catch {
      return String(key);
    }
  }
  return String(key);
}

function withCache(rawKey: unknown, producer: () => ExecutorPayload): ExecutorPayload {
  const key = stableKey(rawKey);
  const now = Date.now();
  const existing = MEMORY_CACHE.get(key);
  if (existing) {
    if (now - existing.timestamp < MEMORY_CACHE_TTL_MS) {
      return { ...existing.payload, from_memory_cache: true };
    }
  }
  const payload = producer();
  MEMORY_CACHE.set(key, { timestamp: now, payload });
  return payload;
}

async function withScorecardCache(
  rawKey: unknown,
  producer: () => Promise<ExecutorPayload>,
): Promise<ExecutorPayload> {
  const key = stableKey(rawKey);
  const now = Date.now();
  const cached = SCORECARD_CACHE.get(key);
  if (cached && now - cached.timestamp < SCORECARD_CACHE_TTL_MS) {
    const payload = await cached.promise;
    return { ...payload, from_memory_cache: true };
  }

  const promise = Promise.resolve()
    .then(producer)
    .catch((error: unknown) => ({
      ok: false,
      type: 'scorecard',
      error: error instanceof Error ? error.message : String(error),
    }));
  SCORECARD_CACHE.set(key, { timestamp: now, promise });

  if (SCORECARD_CACHE.size > SCORECARD_CACHE_MAX_ENTRIES) {
    const oldestKey = SCORECARD_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      SCORECARD_CACHE.delete(oldestKey);
    }
  }

  return promise;
}

function runScorecardWorker(args: string[]): Promise<ExecutorPayload> {
  return new Promise((resolve) => {
    const worker = new Worker(path.join(__dirname, '../workers/scorecard_worker.ts'), {
      workerData: { args },
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    let settled = false;
    const finish = (payload: ExecutorPayload): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(payload);
    };
    const timeout = setTimeout(() => {
      worker.terminate();
      finish({ ok: false, type: 'scorecard', error_code: 'scorecard_timeout', error: 'scorecard calculation timed out' });
    }, 30000);
    timeout.unref();
    worker.once('message', (payload: ExecutorPayload) => finish(payload));
    worker.once('error', (error: Error) => finish({ ok: false, type: 'scorecard', error_code: 'scorecard_worker_error', error: error.message }));
    worker.once('exit', (code: number) => {
      if (code !== 0) finish({ ok: false, type: 'scorecard', error_code: 'scorecard_worker_exit', error: `scorecard worker exited with code ${code}` });
    });
  });
}

function locateBackendBinary(): string | null {
  return findBackendBinary();
}

function locateNodeCli(): string | null {
  return findNodeCli();
}

function runBackend(commandArgs: string[]): ExecutorPayload {
  const binary = locateBackendBinary();
  if (!binary) {
    return {
      available: false,
      ok: false,
      error: 'C++ backend executable not found',
      searched: BACKEND_CANDIDATES,
    };
  }

  const result = spawnSync(binary, commandArgs, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: false,
  });
  if (result.error) {
    return {
      available: true,
      ok: false,
      path: binary,
      error: result.error.message,
    };
  }

  try {
    return {
      available: true,
      path: binary,
      exit_code: result.status,
      ...(JSON.parse(result.stdout) as Record<string, unknown>),
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      available: true,
      ok: false,
      path: binary,
      exit_code: result.status,
      error: `Unable to parse backend JSON: ${message}`,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }
}

function runNodeCli(commandArgs: string[]): ExecutorPayload {
  const cliPath = locateNodeCli();
  if (!cliPath) {
    return {
      ok: false,
      error: 'Sovereign CLI entrypoint not found',
      searched: CLI_CANDIDATES,
    };
  }

  const result = spawnSync(process.execPath, [
    cliPath,
    ...commandArgs,
  ], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: false,
  });
  if (result.error) {
    return {
      ok: false,
      error: result.error.message,
    };
  }

  try {
    return {
      exit_code: result.status,
      cli_path: path.relative(REPO_ROOT, cliPath),
      ...(JSON.parse(result.stdout) as Record<string, unknown>),
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      exit_code: result.status,
      error: `Unable to parse CLI JSON: ${message}`,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }
}

export {
  MEMORY_CACHE,
  MEMORY_CACHE_TTL_MS,
  SCORECARD_CACHE,
  SCORECARD_CACHE_TTL_MS,
  SCORECARD_CACHE_MAX_ENTRIES,
  withCache,
  withScorecardCache,
  runScorecardWorker,
  locateBackendBinary,
  locateNodeCli,
  runBackend,
  runNodeCli,
};

#!/usr/bin/env node
'use strict';

const path = require('node:path');
const {
  DEFAULT_BACKUP_ROOT,
  checkRootDiskSpace,
  completedBackups,
  createHostBackup,
} = require('../../../shared/lib/runtime/host_maintenance');
const {
  errorCode,
  readServiceHeartbeat,
  writeServiceHeartbeat,
} = require('../../../shared/lib/runtime/service_heartbeat');
const { REPO_ROOT } = require('../../../shared/lib/runtime/paths');

function valueArg(args, name) {
  const index = args.indexOf(name);
  return index === -1 ? null : args[index + 1];
}

function optionalNumber(args, env, cliName, envName, { integer = false, positive = false } = {}) {
  const raw = valueArg(args, cliName) ?? env[envName];
  if (raw === undefined || raw === null || raw === '') return undefined;
  const value = Number(raw);
  const valid = Number.isFinite(value) && (!integer || Number.isInteger(value))
    && (positive ? value > 0 : value >= 0);
  if (!valid) {
    const expectation = integer
      ? `${positive ? 'a positive' : 'a non-negative'} integer`
      : `${positive ? 'a positive' : 'a non-negative'} number`;
    throw new Error(`${cliName} / ${envName} requires ${expectation}`);
  }
  return value;
}

function parseHostBackupOptions(args = [], env = process.env) {
  const destination = valueArg(args, '--destination') ?? env.HOST_BACKUP_ROOT;
  const intervalSecs = optionalNumber(
    args,
    env,
    '--interval-secs',
    'HOST_BACKUP_INTERVAL_SECS',
    { positive: true },
  ) ?? 86400;
  const retentionDays = optionalNumber(args, env, '--retention-days', 'HOST_BACKUP_RETENTION_DAYS');
  const retentionMaxCount = optionalNumber(
    args,
    env,
    '--max-count',
    'HOST_BACKUP_MAX_COUNT',
    { integer: true, positive: true },
  );
  return {
    watch: args.includes('--watch'),
    intervalSecs,
    backupRoot: destination ? path.resolve(destination) : DEFAULT_BACKUP_ROOT,
    backupOptions: {
      ...(destination ? { backupRoot: path.resolve(destination) } : {}),
      ...(retentionDays === undefined ? {} : { retentionMaxAgeMs: retentionDays * 24 * 60 * 60 * 1000 }),
      ...(retentionMaxCount === undefined ? {} : { retentionMaxCount }),
    },
  };
}

function newestCompletedBackupAt(backupRoot, sourceRoot = REPO_ROOT, listBackups = completedBackups) {
  const backups = listBackups(backupRoot, sourceRoot);
  if (backups.length === 0) return null;
  return Math.max(...backups.map((backup) => backup.createdAt));
}

function resolveInitialBackupDueAt(options = {}) {
  const now = options.nowMs;
  const intervalMs = options.intervalSecs * 1000;
  const heartbeat = options.heartbeat;
  const heartbeatUsable = heartbeat
    && !['heartbeat_missing', 'heartbeat_invalid', 'heartbeat_missing_timestamp'].includes(heartbeat.reason);
  const heartbeatDueAt = heartbeatUsable ? Date.parse(heartbeat.next_run_at || '') : NaN;
  if (Number.isFinite(heartbeatDueAt) && heartbeatDueAt > now) return heartbeatDueAt;
  const completedAt = options.completedBackupAt;
  if (Number.isFinite(completedAt) && completedAt + intervalMs > now) {
    return completedAt + intervalMs;
  }
  return now;
}

function waitForInterval(milliseconds, signal) {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stopWaiting);
      resolve(true);
    }, milliseconds);
    function stopWaiting() {
      clearTimeout(timer);
      resolve(false);
    }
    signal?.addEventListener('abort', stopWaiting, { once: true });
  });
}

const ALLOWED_SYSTEM_ERROR_CODES = new Set([
  'ENOENT', 'EACCES', 'EPERM', 'ENOSPC', 'EIO', 'EMFILE', 'ENFILE', 'EEXIST', 'ENOTDIR', 'EROFS',
]);

function backupFailure(error, operation) {
  // 1. Bounded, secret-free failure payload formatter for host backup operations.
  // 2. Maps arbitrary thrown values to allowlisted POSIX codes and repo-relative failing paths.
  // 3. Prevents raw host paths or token-bearing error strings from leaking into logs/heartbeats (#106/#108).
  const code = error?.code;
  const payload = {
    error_code: errorCode(error?.message) || 'backup_failed',
    operation,
    system_error_code: ALLOWED_SYSTEM_ERROR_CODES.has(code) ? code : null,
  };
  if (typeof error?.relativePath === 'string' && error.relativePath) {
    payload.failing_path = error.relativePath;
  }
  return payload;
}

async function runBackupAttempt(options) {
  try {
    return await options.createBackup(options.backupOptions);
  } catch (error) {
    return {
      ok: false,
      backup_ok: false,
      ...backupFailure(error, 'create_host_backup'),
      staging_path: null,
      staging_retained: Boolean(error?.stagingPath),
    };
  }
}

async function waitRetryOrAbort(error, scheduleNow, intervalSecs, options, wait, publishHeartbeat) {
  const retryAt = scheduleNow + intervalSecs * 1000;
  publishHeartbeat('host_backup', {
    state: 'degraded',
    attempted: false,
    error_code: errorCode(error.message),
    next_run_at: new Date(retryAt).toISOString(),
  });
  const completedInterval = await wait(intervalSecs * 1000, options.signal);
  if (completedInterval === false || options.signal?.aborted) {
    publishHeartbeat('host_backup', { state: 'stopped', attempted: false, next_run_at: null });
    return true;
  }
  return false;
}

function tryResolveInitialDueAt(options, intervalSecs, scheduleNow, heartbeat) {
  try {
    const completedBackupAt = newestCompletedBackupAt(
      options.backupRoot,
      options.sourceRoot || REPO_ROOT,
      options.listBackups || completedBackups,
    );
    return {
      ok: true,
      dueAt: resolveInitialBackupDueAt({ nowMs: scheduleNow, intervalSecs, heartbeat, completedBackupAt }),
    };
  } catch (error) {
    return { ok: false, error };
  }
}

async function resolveInitialDueAtWithRetry(options, intervalSecs, nowMs, wait, publishHeartbeat) {
  for (;;) {
    const scheduleNow = nowMs();
    const heartbeat = (options.readHeartbeat || readServiceHeartbeat)('host_backup', options.heartbeatOptions);
    const initialDue = resolveInitialBackupDueAt({
      nowMs: scheduleNow,
      intervalSecs,
      heartbeat,
      completedBackupAt: null,
    });
    if (initialDue > scheduleNow) return { aborted: false, dueAt: initialDue };
    const resolved = tryResolveInitialDueAt(options, intervalSecs, scheduleNow, heartbeat);
    if (resolved.ok) return { aborted: false, dueAt: resolved.dueAt };
    const aborted = await waitRetryOrAbort(resolved.error, scheduleNow, intervalSecs, options, wait, publishHeartbeat);
    if (aborted) return { aborted: true, dueAt: null };
  }
}

async function waitForWatchSchedule(options, intervalSecs, nowMs, wait, publishHeartbeat) {
  const resolved = await resolveInitialDueAtWithRetry(options, intervalSecs, nowMs, wait, publishHeartbeat);
  if (resolved.aborted) return false;
  const delayMs = Math.max(0, resolved.dueAt - nowMs());
  if (delayMs <= 0) return true;
  publishHeartbeat('host_backup', {
    state: 'running',
    attempted: false,
    next_run_at: new Date(resolved.dueAt).toISOString(),
  });
  const completedInterval = await wait(delayMs, options.signal);
  if (completedInterval === false || options.signal?.aborted) {
    publishHeartbeat('host_backup', { state: 'stopped', attempted: false, next_run_at: null });
    return false;
  }
  return true;
}

async function runHostBackupLoop(options = {}) {
  const intervalSecs = options.intervalSecs ?? 86400;
  const nowMs = options.nowMs || (() => Date.now());
  const wait = options.sleep || waitForInterval;
  const createBackup = options.createBackup || createHostBackup;
  const publishHeartbeat = options.writeHeartbeat || writeServiceHeartbeat;
  const output = options.output || (() => {});
  const inspectRootDisk = options.checkRootDisk || checkRootDiskSpace;
  const maxCycles = Number.isInteger(options.maxCycles) && options.maxCycles > 0
    ? options.maxCycles
    : null;
  let cycles = 0;

  // Storage precondition: fail-closed filesystem capacity check aborts backup prior to archive generation if disk threshold is breached
  if (options.checkStartupDisk !== false) {
    try {
      inspectRootDisk(options.rootPath || '/', options.rootDiskOptions);
    } catch (error) {
      const failure = {
        ok: false,
        backup_ok: false,
        ...backupFailure(error, 'check_root_disk'),
      };
      publishHeartbeat('host_backup', {
        state: 'degraded',
        attempted: false,
        error_code: failure.error_code,
        next_run_at: null,
      });
      output(failure);
      return {
        cycles: 0,
        result: failure,
        exitCode: 1,
      };
    }
  }

  if (options.watch) {
    const ready = await waitForWatchSchedule(options, intervalSecs, nowMs, wait, publishHeartbeat);
    if (!ready) return { cycles, result: null, exitCode: 0 };
  }

  let result = null;
  /* eslint-disable no-await-in-loop */
  for (;;) {
    if (options.signal?.aborted) {
      publishHeartbeat('host_backup', { state: 'stopped', attempted: false, next_run_at: null });
      break;
    }
    cycles += 1;
    result = await runBackupAttempt({ createBackup, backupOptions: options.backupOptions });
    const nextRunAt = new Date(nowMs() + intervalSecs * 1000).toISOString();
    publishHeartbeat('host_backup', {
      state: result.ok ? 'healthy' : 'degraded',
      success: result.backup_ok === true,
      error_code: result.ok ? null : (result.backup_ok ? 'backup_retention_failed' : (result.error_code || 'backup_failed')),
      next_run_at: nextRunAt,
    });
    output(result);
    if (!options.watch || (maxCycles !== null && cycles >= maxCycles)) break;
    const completedInterval = await wait(intervalSecs * 1000, options.signal);
    if (completedInterval === false || options.signal?.aborted) {
      publishHeartbeat('host_backup', { state: 'stopped', attempted: false, next_run_at: null });
      break;
    }
  }
  /* eslint-enable no-await-in-loop */

  return {
    cycles,
    result,
    exitCode: options.watch ? 0 : exitCodeForResult(result),
  };
}

async function main(args = process.argv.slice(2), dependencies = {}) {
  const parsed = parseHostBackupOptions(args, dependencies.env || process.env);
  const controller = dependencies.signal ? null : new AbortController();
  const signal = dependencies.signal || controller.signal;
  const stop = () => controller?.abort();
  if (parsed.watch && controller) {
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }
  try {
    const result = await runHostBackupLoop({
      ...parsed,
      ...dependencies,
      signal,
      output: dependencies.output || ((payload) => {
        const stream = payload.backup_ok === false ? process.stderr : process.stdout;
        stream.write(`${JSON.stringify(payload, null, 2)}\n`);
      }),
    });
    return result.exitCode;
  } finally {
    if (controller) {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  }
}

function exitCodeForResult(result) {
  if (result.ok) return 0;
  return result.backup_ok ? 3 : 1;
}

if (require.main === module) {
  main().then((exitCode) => {
    process.exitCode = exitCode;
  }).catch((error) => {
    const failure = { ok: false, ...backupFailure(error, 'host_backup_cli') };
    try {
      writeServiceHeartbeat('host_backup', { state: 'degraded', error_code: failure.error_code });
    } catch (heartbeatError) {
      process.stderr.write(`${JSON.stringify({ ok: false, ...backupFailure(heartbeatError, 'write_backup_heartbeat') })}\n`);
    }
    process.stderr.write(`${JSON.stringify(failure)}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  exitCodeForResult,
  main,
  newestCompletedBackupAt,
  parseHostBackupOptions,
  resolveInitialBackupDueAt,
  runHostBackupLoop,
  waitForInterval,
};

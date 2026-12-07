'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
import { fileURLToPath as __fileURLToPath } from 'node:url';
import * as __pathMod from 'node:path';
const __filename = __fileURLToPath(import.meta.url);
const __dirname = __pathMod.dirname(__filename);


const fs = require('node:fs');
const path = require('node:path');
const { writeJson } = require('../../research/contracts/analysis/validation.ts');
const { errorCode, writeServiceHeartbeat } = require('./service_heartbeat.ts');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

interface LoopStatus {
  running?: boolean; startedAt?: string; pid?: number; intervalMs?: number; iteration?: number;
  lastRunAt?: string; lastError?: string; lastErrorAt?: string; healthyAt?: string;
  stale?: boolean; staleForSec?: number; crashed?: boolean; crashedAt?: string;
}
type StatusPatch = Record<string, unknown>;
type StepResult = { ok?: boolean; reason?: string; error?: string } | void;
type LoopFunction = (context: { name: string; iteration: number; startedAt: string }) => StepResult | Promise<StepResult>;
type LoopHandle = { stop: () => void };

function _statusPath(): string {
  return process.env.SOVEREIGN_RUN_STATUS_PATH
    || path.join(REPO_ROOT, 'storage', 'data', 'run_status.json');
}

// Active loop handles — in-memory only, cleared on stop
interface LoopInfo { running?: boolean; startedAt?: string; pid?: number; intervalMs?: number; iteration?: number; lastRunAt?: string; healthyAt?: string; lastError?: string; lastErrorAt?: string; crashed?: boolean; crashedAt?: string; stale?: boolean; staleForSec?: number }
interface LoopStep { ok?: boolean; reason?: string; error?: string }
interface LoopOptions { continueOnError?: boolean }
const _loops = new Map<string, { stop: () => void }>();

function _readStatus(): Record<string, LoopInfo> {
  try { return JSON.parse(fs.readFileSync(_statusPath(), 'utf8')); }
  catch { return {}; }
}

function _writeStatus(name: string, patch: Partial<LoopInfo> | null) {
  const status = _readStatus();
  if (patch === null) {
    delete status[name];
  } else {
    status[name] = Object.assign({}, status[name] || {}, patch);
  }
  const p = _statusPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeJson(p, status);
}

function _heartbeat(name: string, patch: Record<string, unknown>) {
  try {
    writeServiceHeartbeat(name, patch);
  } catch (_) {
    // A telemetry failure must not stop the owned loop or change its safety policy.
  }
}

/**
 * Start a named persistent loop.
 * fn receives { name, iteration, startedAt } and may be async.
 * Returns { stop(), name, status }.
 */
function startLoop(name: string, fn: (context: { name: string; iteration: number; startedAt: string }) => Promise<LoopStep | void> | LoopStep | void, intervalMs: number, opts: LoopOptions = {}) {
  if (_loops.has(name)) throw new Error(`Loop '${name}' is already running`);

  const continueOnError = opts.continueOnError !== false; // default true
  const startedAt = new Date().toISOString();
  let iteration = 0;
  let stopped = false;
  let clearTimer: (() => void) | null = null;

  _writeStatus(name, { running: true, startedAt, pid: process.pid, intervalMs, iteration: 0 });
  _heartbeat(name, { state: 'starting', next_run_at: new Date(Date.now() + intervalMs).toISOString() });

  async function tick() {
    if (stopped) return;
    iteration++;
    const now = new Date().toISOString();
    try {
      const stepResult = await fn({ name, iteration, startedAt });
      if (stepResult && stepResult.ok === false) {
        const code = stepResult.reason || stepResult.error || 'step_failed';
        _writeStatus(name, { iteration, lastRunAt: now, lastError: code, lastErrorAt: new Date().toISOString() });
        _heartbeat(name, { state: 'degraded', last_attempt_at: now, error_code: code, next_run_at: new Date(Date.now() + intervalMs).toISOString() });
      } else {
        _writeStatus(name, { iteration, lastRunAt: now, healthyAt: new Date().toISOString() });
        _heartbeat(name, { state: 'healthy', last_attempt_at: now, success: true, next_run_at: new Date(Date.now() + intervalMs).toISOString() });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = errorCode(msg) || 'service_failed';
      const errorPatch = { iteration, lastRunAt: now, lastError: code, lastErrorAt: new Date().toISOString() };
      const heartbeatPatch = { state: 'degraded', last_attempt_at: now, error_code: code };
      if (!continueOnError) {
        stopped = true;
        _loops.delete(name);
        _writeStatus(name, { ...errorPatch, running: false, crashed: true, crashedAt: new Date().toISOString() });
        _heartbeat(name, heartbeatPatch);
        return;
      }
      _writeStatus(name, errorPatch);
      _heartbeat(name, { ...heartbeatPatch, next_run_at: new Date(Date.now() + intervalMs).toISOString() });
    }
    if (!stopped) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, intervalMs);
        clearTimer = () => { clearTimeout(t); resolve(); };
      });
      clearTimer = null;
      tick();
    }
  }

  function stop() {
    stopped = true;
    if (clearTimer) clearTimer();
    _loops.delete(name);
    _writeStatus(name, null);
    _heartbeat(name, { state: 'stopped', attempted: false, next_run_at: null });
  }

  const handle = { stop };
  _loops.set(name, handle);
  Promise.resolve().then(tick);

  return { stop, name, get status() { return _readStatus()[name] || null; } };
}

function stopLoop(name: string) {
  const h = _loops.get(name);
  if (!h) return false;
  h.stop();
  return true;
}

function stopAll() {
  for (const h of _loops.values()) h.stop();
}

function getStatus(): Record<string, LoopInfo> {
  const raw = _readStatus();
  const now = Date.now();
  for (const info of Object.values(raw)) {
    if (!info || typeof info !== 'object') continue;
    if (info.running && info.lastRunAt && info.intervalMs) {
      const sinceLastRun = now - new Date(info.lastRunAt).getTime();
      info.stale = sinceLastRun > 2 * info.intervalMs;
      if (info.stale) info.staleForSec = Math.round(sinceLastRun / 1000);
    }
  }
  return raw;
}

function isRunning(name: string) { return _loops.has(name); }

function installShutdownHandlers() {
  const shutdown = (sig: NodeJS.Signals) => {
    console.log(`\n[run_loop] ${sig} — stopping all loops`);
    stopAll();
    setTimeout(() => process.exit(0), 500);
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT',  () => shutdown('SIGINT'));
}

export { startLoop, stopLoop, stopAll, getStatus, isRunning, installShutdownHandlers };

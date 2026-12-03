#!/usr/bin/env node
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);

const { probeHost } = require('../../../shared/lib/runtime/host_maintenance') as {
  probeHost: (opts?: Record<string, unknown>) => HostProbeResult;
};
const { errorCode, writeServiceHeartbeat } = require('../../../shared/lib/runtime/service_heartbeat') as {
  errorCode: (msg?: unknown) => string | null;
  writeServiceHeartbeat: (service: string, payload: Record<string, unknown>) => void;
};

export interface HostProbeResult {
  ok?: boolean;
  state?: string;
  error_code?: string | null;
  checks?: {
    runner?: { reason?: string };
    disk?: { reason?: string };
    canonical_data?: { reason?: string };
    resource_pressure?: { ok?: boolean; reason?: string };
  };
  [key: string]: unknown;
}

export interface HostHealthOptions {
  watch: boolean;
  intervalSecs: number;
  probeOptions: {
    tsMaxAgeMs: number;
    runnerMaxAgeMs: number;
    minFreeBytes: number;
    minFreePercent: number;
    checkRunner: boolean;
  };
}

export interface HostHealthLoopOptions extends Partial<HostHealthOptions> {
  nowMs?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<boolean>;
  probeHost?: (opts?: Record<string, unknown>) => HostProbeResult;
  writeHeartbeat?: (service: string, payload: Record<string, unknown>) => void;
  output?: (payload: HostProbeResult) => void;
  maxCycles?: number;
  signal?: AbortSignal;
  env?: Record<string, string | undefined>;
}

function numericArg(args: string[], name: string, fallback: number): number {
  const index = args.indexOf(name);
  if (index === -1) return fallback;
  const value = Number(args[index + 1]);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} requires a non-negative number`);
  return value;
}

export function parseHostHealthOptions(args: string[] = [], env: Record<string, string | undefined> = process.env): HostHealthOptions {
  const intervalSecs = numericArg(
    args,
    '--interval-secs',
    Number(env.HOST_HEALTH_INTERVAL_SECS || 300),
  );
  if (intervalSecs <= 0) throw new Error('--interval-secs requires a positive number');
  return {
    watch: args.includes('--watch'),
    intervalSecs,
    probeOptions: {
      tsMaxAgeMs: numericArg(args, '--ts-max-age-min', 120) * 60 * 1000,
      runnerMaxAgeMs: numericArg(args, '--runner-max-age-min', 75) * 60 * 1000,
      minFreeBytes: numericArg(args, '--min-free-gb', 10) * 1024 ** 3,
      minFreePercent: numericArg(args, '--min-free-percent', 10),
      checkRunner: !args.includes('--no-runner'),
    },
  };
}

export function waitForInterval(milliseconds: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stopWaiting);
      resolve(true);
    }, milliseconds);
    function stopWaiting(): void {
      clearTimeout(timer);
      resolve(false);
    }
    signal?.addEventListener('abort', stopWaiting, { once: true });
  });
}

export async function runHostHealthLoop(options: HostHealthLoopOptions = {}): Promise<{
  cycles: number;
  result: HostProbeResult;
  exitCode: number;
}> {
  const watch = options.watch === true;
  const intervalSecs = options.intervalSecs ?? 300;
  const nowMs = options.nowMs || (() => Date.now());
  const wait = options.sleep || waitForInterval;
  const inspectHost = options.probeHost || probeHost;
  const publishHeartbeat = options.writeHeartbeat || writeServiceHeartbeat;
  const output = options.output || (() => {});
  const maxCycles = typeof options.maxCycles === 'number' && Number.isInteger(options.maxCycles) && options.maxCycles > 0
    ? options.maxCycles
    : null;
  let cycles = 0;
  let lastResult: HostProbeResult = {};

  for (;;) {
    cycles += 1;
    try {
      lastResult = inspectHost(options.probeOptions);
    } catch (error: unknown) {
      lastResult = { ok: false, error_code: errorCode(error instanceof Error ? error.message : String(error)) };
    }
    const reason = lastResult.checks?.runner?.reason
      || lastResult.checks?.disk?.reason
      || lastResult.checks?.canonical_data?.reason
      || (lastResult.checks?.resource_pressure?.ok === false
        ? lastResult.checks.resource_pressure.reason
        : null)
      || lastResult.error_code;
    const nextRunAt = new Date(nowMs() + intervalSecs * 1000).toISOString();
    const state = lastResult.state === 'unknown' ? 'unknown'
      : (lastResult.ok ? 'healthy' : 'degraded');
    publishHeartbeat('host_health', {
      state: state === 'unknown' ? 'unavailable' : state,
      success: state === 'healthy' ? true : (state === 'degraded' ? false : undefined),
      error_code: state === 'unknown' ? null : (lastResult.ok ? null : errorCode(reason)),
      details: state === 'unknown' ? (lastResult.checks?.resource_pressure?.reason || 'health_scope_unknown') : null,
      next_run_at: nextRunAt,
    });
    output(lastResult);
    if (!watch || (maxCycles !== null && cycles >= maxCycles)) break;
    const completedInterval = await wait(intervalSecs * 1000, options.signal);
    if (completedInterval === false || options.signal?.aborted) {
      publishHeartbeat('host_health', {
        state: 'stopped',
        attempted: false,
        next_run_at: null,
      });
      break;
    }
  }

  const exitCode = watch || lastResult.state === 'unknown' || lastResult.ok ? 0 : 1;
  return { cycles, result: lastResult, exitCode };
}

export async function main(args: string[] = process.argv.slice(2), dependencies: HostHealthLoopOptions = {}): Promise<number> {
  const options = parseHostHealthOptions(args, dependencies.env || process.env);
  const controller = dependencies.signal ? null : new AbortController();
  const signal = dependencies.signal || controller!.signal;
  const stop = () => controller?.abort();
  if (options.watch && controller) {
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }
  try {
    const result = await runHostHealthLoop({
      ...options,
      ...dependencies,
      signal,
      output: dependencies.output || ((payload) => {
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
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

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().then((exitCode) => {
    process.exitCode = exitCode;
  }).catch((error: unknown) => {
    const msg = error instanceof Error ? error.message : String(error);
    try { writeServiceHeartbeat('host_health', { state: 'degraded', error: msg }); } catch {}
    process.stderr.write(`${JSON.stringify({ ok: false, error_code: errorCode(msg) })}\n`);
    process.exitCode = 2;
  });
}

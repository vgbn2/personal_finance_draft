'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const fs = require('node:fs');

/**
 * Compute-engine telemetry emitter for C++ vs JS execution attribution.
 *
 * What is it? A zero-overhead JSONL trace writer gated on SOVEREIGN_COMPUTE_TRACE_LOG.
 * What does it do? Appends one structured attribution record whenever a native C++ binary
 * or JS fallback calculation stage runs, tagged with the active audit run_id and case_id.
 * Why is it needed? Without direct entry/completion traces from both native and JS paths,
 * a test cannot prove whether C++ or a silent JS fallback produced the displayed result.
 */
function recordComputeEvent(event: { stage?: string; command?: string; engine?: string; binaryPath?: string; ok?: boolean; durationMs?: number; detail?: string } = {}) {
  const logPath = process.env.SOVEREIGN_COMPUTE_TRACE_LOG;
  if (!logPath) return;

  const record = {
    type: 'compute_trace',
    ts: new Date().toISOString(),
    pid: process.pid,
    run_id: process.env.SOVEREIGN_AUDIT_RUN_ID || null,
    case_id: process.env.SOVEREIGN_AUDIT_CASE_ID || null,
    stage: event.stage || 'unknown',
    command: event.command || null,
    engine: event.engine || 'unknown',
    binary_path: event.binaryPath || null,
    ok: event.ok !== undefined ? Boolean(event.ok) : null,
    duration_ms: Number.isFinite(event.durationMs) ? event.durationMs : null,
    detail: event.detail || null,
  };

  try {
    fs.appendFileSync(logPath, JSON.stringify(record) + '\n', 'utf8');
  } catch (_) {
    // Telemetry must never break command execution if the trace path is unavailable.
  }
}

export { recordComputeEvent };

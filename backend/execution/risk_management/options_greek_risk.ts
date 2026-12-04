import type { BackendBridgeModule } from '../../services/runtime/backend_bridge.ts';
import type { PathsModule } from '../../services/runtime/paths.ts';
import { createRequire as __createRequire } from "node:module";
const require = __createRequire(import.meta.url);


const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const { isCppDisabled } = require('../../services/runtime/backend_bridge.ts') as BackendBridgeModule;
const { findBackendBinary } = require('../../services/runtime/paths.ts') as PathsModule;
const { recordComputeEvent } = require('../../services/runtime/compute_trace.ts') as { recordComputeEvent: (event?: Record<string, unknown>) => void };

export interface OptionsGreeksInput {
  delta?: number;
  gamma?: number;
  vega?: number;
  theta?: number;
}

export interface OptionsRiskLimits {
  max_gamma?: number | null;
  max_vega?: number | null;
  max_delta?: number | null;
  fail_closed?: boolean;
}

export interface OptionsRiskDecision {
  type: 'options_risk_decision';
  approved: boolean;
  halt_trading: boolean;
  limit: number;
  observed_value: number;
  reason: string;
}

function failClosedDecision(limit: number, reason: string): OptionsRiskDecision {
  return {
    type: 'options_risk_decision',
    approved: false,
    halt_trading: true,
    limit,
    observed_value: 0,
    reason,
  };
}

// Fail-closed Options Greek pre-trade risk bridge to the native C++ PreTradeRisk engine.
// Discovers sovereign_wealth via canonical findBackendBinary() and delegates all risk checks to C++.
// Without fail-closed enforcement, missing or disabled C++ binaries would silently fall back to divergent JS math.
function validateOptionsGreeks(
  greeks: OptionsGreeksInput = {},
  limits: OptionsRiskLimits = {},
): OptionsRiskDecision {
  const delta = Number(greeks.delta ?? 0);
  const gamma = Number(greeks.gamma ?? 0);
  const vega = Number(greeks.vega ?? 0);
  const theta = Number(greeks.theta ?? 0);

  const maxGamma = limits.max_gamma != null ? Number(limits.max_gamma) : 50.0;
  const maxVega = limits.max_vega != null ? Number(limits.max_vega) : 10000.0;
  const maxDelta = limits.max_delta != null ? Number(limits.max_delta) : 5.0;

  if (isCppDisabled()) {
    recordComputeEvent({ stage: 'options_greek_risk', command: 'risk options', engine: 'js_fallback', ok: false, detail: 'C++ disabled; fail-closed' });
    return failClosedDecision(
      maxGamma,
      'CRITICAL: Native C++ PreTradeRisk engine disabled via SOVEREIGN_DISABLE_CPP (fail-closed).',
    );
  }

  const binary = findBackendBinary();
  if (!binary) {
    recordComputeEvent({ stage: 'options_greek_risk', command: 'risk options', engine: 'js_fallback', ok: false, detail: 'C++ binary unavailable; fail-closed' });
    return failClosedDecision(
      maxGamma,
      'CRITICAL: Native C++ PreTradeRisk binary not found via findBackendBinary() (fail-closed).',
    );
  }

  const args = [
    'risk',
    'options',
    '--delta', String(delta),
    '--gamma', String(gamma),
    '--vega', String(vega),
    '--theta', String(theta),
    '--max-gamma', String(maxGamma),
    '--max-vega', String(maxVega),
    '--max-delta', String(maxDelta),
  ];

  const res = spawnSync(binary, args, {
    encoding: 'utf8',
    timeout: 2000,
    shell: false,
  });

  recordComputeEvent({ stage: 'options_greek_risk', command: 'risk options', engine: 'native_cpp', binaryPath: binary, ok: res.status === 0, detail: res.error?.message ?? null });

  if (res.error) {
    return failClosedDecision(
      maxGamma,
      `CRITICAL: Native C++ PreTradeRisk execution failed (${res.error.message}) (fail-closed).`,
    );
  }

  if (res.status !== 0 && !res.stdout) {
    return failClosedDecision(
      maxGamma,
      `CRITICAL: Native C++ PreTradeRisk exited with status ${String(res.status)} (fail-closed).`,
    );
  }

  const raw = (res.stdout || '').trim();
  if (!raw) {
    return failClosedDecision(
      maxGamma,
      'CRITICAL: Native C++ PreTradeRisk returned empty output (fail-closed).',
    );
  }

  try {
    const parsed = JSON.parse(raw) as Partial<OptionsRiskDecision>;
    if (parsed && typeof parsed.approved === 'boolean') {
      return {
        type: 'options_risk_decision',
        approved: parsed.approved,
        halt_trading: Boolean(parsed.halt_trading),
        limit: Number(parsed.limit ?? maxGamma),
        observed_value: Number(parsed.observed_value ?? 0),
        reason: String(parsed.reason ?? ''),
      };
    }
  } catch {
    return failClosedDecision(
      maxGamma,
      'CRITICAL: Native C++ PreTradeRisk returned invalid JSON (fail-closed).',
    );
  }

  return failClosedDecision(
    maxGamma,
    'CRITICAL: Native C++ PreTradeRisk returned malformed decision payload (fail-closed).',
  );
}

export interface OptionsGreekRiskModule {
  validateOptionsGreeks: typeof validateOptionsGreeks;
}

export { validateOptionsGreeks };

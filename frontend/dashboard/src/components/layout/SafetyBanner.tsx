import { ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import type { ExecutionMode, KillSwitchState } from '../../lib/use_runtime_safety';
import { cn } from '../../lib/utils';

interface SafetyBannerProps {
  executionMode: ExecutionMode;
  killSwitch: KillSwitchState;
  onJumpToSafety: () => void;
}

// What: Persistent fail-closed safety banner mounted directly beneath the TopBar.
// Does: Renders LIVE, KILL ENGAGED, PAPER (live blocked), or UNKNOWN fail-closed status using shared runtime safety state.
// Why: Ensures operators always have an unambiguous, high-contrast safety indicator that never defaults to a false-green live state.
export function SafetyBanner({
  executionMode,
  killSwitch,
  onJumpToSafety,
}: SafetyBannerProps) {
  let stateKey = 'paper';
  let tone = 'border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[var(--text-muted)]';
  let message = 'PAPER MODE — Live order execution blocked (LIVE_TRADING=false).';
  let Icon = ShieldCheck;

  if (killSwitch === 'engaged') {
    stateKey = 'kill-engaged';
    tone = 'border-[var(--color-brand-red)]/60 bg-red-950/35 text-red-300';
    message = 'KILL SWITCH ENGAGED — All live and automated order execution halted.';
    Icon = ShieldAlert;
  } else if (executionMode === 'live') {
    stateKey = 'live';
    tone = 'border-[var(--color-brand-red)]/60 bg-red-950/30 text-red-300';
    message = 'LIVE EXECUTION ARMED — Real capital execution is enabled on this node.';
    Icon = ShieldAlert;
  } else if (executionMode === 'unknown' || killSwitch === 'unknown') {
    stateKey = 'unknown';
    tone = 'border-[var(--color-brand-amber)]/50 bg-amber-950/20 text-amber-300';
    message = 'SAFETY TELEMETRY UNKNOWN — Fail-closed guard active; live actions blocked until backend responds.';
    Icon = ShieldQuestion;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-safety-banner={stateKey}
      className={cn(
        'px-3 py-1 border-b flex items-center justify-between gap-2 text-[10px] font-mono shrink-0 min-w-0',
        tone,
      )}
    >
      <div className="flex items-center gap-2 min-w-0">
        <Icon className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate font-semibold tracking-wide">{message}</span>
      </div>
      <button
        type="button"
        onClick={onJumpToSafety}
        className="shrink-0 px-2 py-0.5 border border-current/30 hover:bg-white/5 uppercase tracking-wider text-[9px] font-bold cursor-pointer"
      >
        Safety Controls
      </button>
    </div>
  );
}

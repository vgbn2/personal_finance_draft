import { RefreshCw, ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import {
  getWorkspacePreset,
  type MarketScope,
  type WorkspaceId,
} from '../../lib/terminal_workspace';
import type { ServiceAndSafetyState } from '../../lib/use_runtime_safety';
import { cn } from '../../lib/utils';

type FooterTelemetry = ServiceAndSafetyState & { refresh: () => Promise<void> };

// What: Fail-closed static fallback telemetry for standalone StatusFooter renders.
// Does: Supplies `'unknown'` kill-switch state and no-op refresh when no parent telemetry prop is passed.
// Why: Calling `useFooterTelemetry()` inside StatusFooter caused duplicate telemetry polling alongside `App.tsx`.
const FALLBACK_TELEMETRY: FooterTelemetry = {
  servicesOk: null,
  killSwitch: 'unknown',
  loading: false,
  refresh: async () => {},
};

interface StatusFooterProps {
  workspace: WorkspaceId;
  showSplit: boolean;
  marketScope: MarketScope;
  onJumpToSafety: () => void;
  telemetry?: FooterTelemetry;
}

// Permanent 28px bottom telemetry and fail-closed kill-switch footer.
// Displays service status, active workspace, effective split/single layout, derived market scope, and 3-state kill-switch status (ENGAGED / DISENGAGED / UNKNOWN).
// Without strict fail-closed parsing and effective split state, offline backends falsely show green ready indicators and narrow viewports falsely claim SPLIT mode.
export function StatusFooter({
  workspace,
  showSplit,
  marketScope,
  onJumpToSafety,
  telemetry,
}: StatusFooterProps) {
  const { servicesOk, killSwitch, loading, refresh } = telemetry ?? FALLBACK_TELEMETRY;

  const wsPreset = getWorkspacePreset(workspace);
  const serviceDotColor = servicesOk === true
    ? 'bg-[var(--color-brand-green)]'
    : servicesOk === false
      ? 'bg-[var(--color-brand-amber)]'
      : 'bg-slate-500';

  const killLabel = killSwitch === 'engaged'
    ? 'KILL: ENGAGED'
    : killSwitch === 'disengaged'
      ? 'KILL: DISENGAGED'
      : 'KILL: UNKNOWN';

  const killStyle = killSwitch === 'engaged'
    ? 'border-[var(--color-brand-red)] text-[var(--color-brand-red)] bg-[var(--color-brand-red)]/10'
    : killSwitch === 'disengaged'
      ? 'border-[var(--color-brand-green)]/70 text-[var(--color-brand-green)] bg-[var(--color-brand-green)]/10 hover:bg-[var(--color-brand-green)]/20'
      : 'border-[var(--color-brand-amber)]/70 text-[var(--color-brand-amber)] bg-[var(--color-brand-amber)]/10 hover:bg-[var(--color-brand-amber)]/20';

  return (
    <footer
      aria-label="Terminal telemetry status bar"
      className="dashboard-footer min-h-[28px] px-2.5 bg-[var(--bg-secondary)] border-t border-[var(--border-subtle)] flex items-center justify-between gap-2 text-[10px] font-mono text-[var(--text-muted)] shrink-0 overflow-hidden whitespace-nowrap"
    >
      <div className="flex items-center gap-2.5 min-w-0 overflow-hidden">
        <span className="inline-flex items-center gap-1.5 shrink-0" title="Backend service health">
          <span className={cn('w-2 h-2 rounded-full inline-block', serviceDotColor)} />
          <span className="text-[var(--text-main)]">
            {servicesOk === true ? 'SYS OK' : servicesOk === false ? 'SYS OFFLINE' : 'SYS CHECK'}
          </span>
        </span>

        <span className="text-[var(--border-focus)] shrink-0">|</span>

        <span className="text-[var(--color-brand-cyan)] shrink-0">
          [{wsPreset.code}] {wsPreset.label.toUpperCase()}
        </span>

        <span className="hidden sm:inline text-[var(--border-focus)] shrink-0">|</span>
        <span className="hidden sm:inline uppercase shrink-0" data-footer-layout={showSplit ? 'split' : 'single'}>
          {showSplit ? 'SPLIT' : 'SINGLE'}
        </span>

        <span className="hidden md:inline text-[var(--border-focus)] shrink-0">|</span>
        <span className="hidden md:inline uppercase text-[var(--text-main)] shrink-0" data-footer-scope={marketScope}>
          {marketScope.toUpperCase()}
        </span>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => { void refresh(); }}
          aria-label="Refresh telemetry footer"
          title="Refresh service health and kill-switch status"
          className="min-h-[24px] min-w-[24px] px-1.5 inline-flex items-center justify-center border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-tertiary)] focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]"
        >
          <RefreshCw className={cn('w-3 h-3', loading && 'animate-spin')} />
        </button>

        <button
          type="button"
          onClick={onJumpToSafety}
          data-kill-switch-pill={killSwitch}
          className={cn(
            'min-h-[24px] px-2 inline-flex items-center gap-1 border uppercase tracking-wider font-bold transition-colors focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]',
            killStyle,
          )}
          title={killSwitch === 'unknown' ? 'Kill switch status unknown (backend unreachable or invalid payload)' : 'Jump to Edge Bot / Ops safety controls'}
        >
          {killSwitch === 'engaged' ? (
            <ShieldAlert className="w-3 h-3" />
          ) : killSwitch === 'disengaged' ? (
            <ShieldCheck className="w-3 h-3" />
          ) : (
            <ShieldQuestion className="w-3 h-3" />
          )}
          <span>{killLabel}</span>
        </button>
      </div>
    </footer>
  );
}

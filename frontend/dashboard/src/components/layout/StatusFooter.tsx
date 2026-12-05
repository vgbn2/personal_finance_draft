import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { API_ENDPOINTS, getAuthHeaders } from '../../lib/api';
import {
  getWorkspacePreset,
  type MarketScope,
  type WorkspaceId,
} from '../../lib/terminal_workspace';
import { cn } from '../../lib/utils';

interface StatusFooterProps {
  workspace: WorkspaceId;
  splitEnabled: boolean;
  marketScope: MarketScope;
  onJumpToSafety: () => void;
}

interface TelemetryFooterState {
  servicesOk: boolean | null;
  killSwitchEngaged: boolean;
  killSwitchReachable: boolean;
  loading: boolean;
}

// Permanent 28px bottom telemetry & kill-switch footer.
// Queries `/api/system/service-health` and `/api/kill-switch` once on mount (plus manual refresh) and exposes a 1-click safety jump without background polling noise.
// Without a permanent status bar, active workspace, market domain, and kill-switch state scroll out of view while inspecting dense tables or charts.
export function StatusFooter({
  workspace,
  splitEnabled,
  marketScope,
  onJumpToSafety,
}: StatusFooterProps) {
  const [state, setState] = useState<TelemetryFooterState>({
    servicesOk: null,
    killSwitchEngaged: false,
    killSwitchReachable: false,
    loading: false,
  });

  const refresh = useCallback(async () => {
    setState((prev) => ({ ...prev, loading: true }));
    try {
      const headers = await getAuthHeaders();
      const [healthRes, killRes] = await Promise.allSettled([
        fetch(API_ENDPOINTS.SERVICE_HEALTH, { headers }),
        fetch(`${API_ENDPOINTS.KILL_SWITCH}?command=status`, { headers }),
      ]);

      let servicesOk: boolean | null = null;
      if (healthRes.status === 'fulfilled' && healthRes.value.ok) {
        const body = await healthRes.value.json().catch(() => null);
        servicesOk = body?.ok === true;
      } else if (healthRes.status === 'fulfilled') {
        servicesOk = false;
      }

      let killSwitchEngaged = false;
      let killSwitchReachable = false;
      if (killRes.status === 'fulfilled' && killRes.value.ok) {
        const body = await killRes.value.json().catch(() => null);
        killSwitchReachable = true;
        killSwitchEngaged = Boolean(body?.active || body?.engaged || body?.halted || body?.status === 'engaged');
      }

      setState({
        servicesOk,
        killSwitchEngaged,
        killSwitchReachable,
        loading: false,
      });
    } catch {
      setState({
        servicesOk: false,
        killSwitchEngaged: false,
        killSwitchReachable: false,
        loading: false,
      });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const wsPreset = getWorkspacePreset(workspace);
  const serviceDotColor = state.servicesOk === true
    ? 'bg-[var(--color-brand-green)]'
    : state.servicesOk === false
      ? 'bg-[var(--color-brand-amber)]'
      : 'bg-slate-500';

  return (
    <footer
      aria-label="Terminal telemetry status bar"
      className="dashboard-footer min-h-[28px] px-2.5 bg-[var(--bg-secondary)] border-t border-[var(--border-subtle)] flex items-center justify-between gap-2 text-[10px] font-mono text-[var(--text-muted)] shrink-0 overflow-hidden whitespace-nowrap"
    >
      <div className="flex items-center gap-2.5 min-w-0 overflow-hidden">
        <span className="inline-flex items-center gap-1.5 shrink-0" title="Backend service health">
          <span className={cn('w-2 h-2 rounded-full inline-block', serviceDotColor)} />
          <span className="text-[var(--text-main)]">
            {state.servicesOk === true ? 'SYS OK' : state.servicesOk === false ? 'SYS DEGRADED' : 'SYS LOCAL'}
          </span>
        </span>

        <span className="text-[var(--border-focus)] shrink-0">|</span>

        <span className="text-[var(--color-brand-cyan)] shrink-0">
          [{wsPreset.code}] {wsPreset.label.toUpperCase()}
        </span>

        <span className="hidden sm:inline text-[var(--border-focus)] shrink-0">|</span>
        <span className="hidden sm:inline uppercase shrink-0">
          {splitEnabled ? 'SPLIT' : 'SINGLE'}
        </span>

        <span className="hidden md:inline text-[var(--border-focus)] shrink-0">|</span>
        <span className="hidden md:inline uppercase text-[var(--text-main)] shrink-0">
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
          <RefreshCw className={cn('w-3 h-3', state.loading && 'animate-spin')} />
        </button>

        <button
          type="button"
          onClick={onJumpToSafety}
          data-kill-switch-pill={state.killSwitchEngaged ? 'armed' : 'ready'}
          className={cn(
            'min-h-[24px] px-2 inline-flex items-center gap-1 border uppercase tracking-wider font-bold transition-colors focus-visible:outline-2 focus-visible:outline-[var(--color-brand-cyan)]',
            state.killSwitchEngaged
              ? 'border-[var(--color-brand-red)] text-[var(--color-brand-red)] bg-[var(--color-brand-red)]/10'
              : 'border-[var(--color-brand-green)]/60 text-[var(--color-brand-green)] bg-[var(--color-brand-green)]/10 hover:bg-[var(--color-brand-green)]/20',
          )}
          title={state.killSwitchReachable ? 'Jump to safety & kill-switch controls' : 'Jump to Edge Bot / Ops safety controls'}
        >
          {state.killSwitchEngaged ? <ShieldAlert className="w-3 h-3" /> : <ShieldCheck className="w-3 h-3" />}
          <span>KILL: {state.killSwitchEngaged ? 'ARMED' : 'READY'}</span>
        </button>
      </div>
    </footer>
  );
}

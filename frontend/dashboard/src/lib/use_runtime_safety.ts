import { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL, API_ENDPOINTS, getAuthHeaders } from './api';

export type ExecutionMode = 'live' | 'paper' | 'unknown';
export type KillSwitchState = 'engaged' | 'disengaged' | 'unknown';

export interface ServiceAndSafetyState {
  servicesOk: boolean | null;
  killSwitch: KillSwitchState;
  loading: boolean;
}

// Fail-closed execution-mode parser for `/api/client/status`.
// Returns `'live'` or `'paper'` only when the HTTP response is OK and contains a boolean `runtime_policy.value.can_execute`, otherwise `'unknown'`.
// Without fail-closed parsing, network failures or HTML SPA fallback responses would falsely claim PAPER mode while backend state is indeterminate.
export function parseExecutionMode(ok: boolean, body: unknown): ExecutionMode {
  if (!ok || !body || typeof body !== 'object') return 'unknown';
  const canExecute = (body as { runtime_policy?: { value?: { can_execute?: unknown } } })
    .runtime_policy?.value?.can_execute;
  if (canExecute === true) return 'live';
  if (canExecute === false) return 'paper';
  return 'unknown';
}

// Fail-closed kill-switch parser matching the canonical C++ contract (`status: 'engaged' | 'disengaged'`).
// Returns `'engaged'` or `'disengaged'` only when HTTP is OK, `body.ok === true`, and `body.status` matches one of those two exact values; everything else returns `'unknown'`.
// Without strict schema validation, HTTP 200 HTML SPA fallbacks or 503 errors would fall through to a false-green ready state.
export function parseKillSwitchState(ok: boolean, body: unknown): KillSwitchState {
  if (!ok || !body || typeof body !== 'object') return 'unknown';
  const record = body as { ok?: unknown; status?: unknown };
  if (record.ok !== true) return 'unknown';
  if (record.status === 'engaged') return 'engaged';
  if (record.status === 'disengaged') return 'disengaged';
  return 'unknown';
}

// Shared execution-mode hook querying `/api/client/status` once on mount.
// Supplies a single source of truth (`'live' | 'paper' | 'unknown'`) to TopBar and workspace chrome.
// Without a single shared fetch, TopBar and workspace banners contradict each other when live execution is enabled or the API is offline.
export function useExecutionMode(): ExecutionMode {
  const [mode, setMode] = useState<ExecutionMode>('unknown');

  useEffect(() => {
    let cancelled = false;
    getAuthHeaders()
      .then((headers) => fetch(`${API_BASE_URL}/api/client/status`, { headers }))
      .then(async (res) => {
        let body: unknown = null;
        try {
          body = await res.json();
        } catch {
          body = null;
        }
        if (!cancelled) {
          setMode(parseExecutionMode(res.ok, body));
        }
      })
      .catch(() => {
        if (!cancelled) setMode('unknown');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return mode;
}

// Shared fail-closed telemetry and kill-switch hook for StatusFooter.
// Queries `/api/system/service-health` and `/api/kill-switch?command=status` on mount and on manual refresh, strictly failing closed to `'unknown'` on non-JSON or error responses.
// Without strict JSON parsing and `ok === true` verification, Vite preview's HTML 200 fallback masks unreachable backends as healthy.
export function useFooterTelemetry(): ServiceAndSafetyState & { refresh: () => Promise<void> } {
  const [state, setState] = useState<ServiceAndSafetyState>({
    servicesOk: null,
    killSwitch: 'unknown',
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

      let servicesOk: boolean | null = false;
      if (healthRes.status === 'fulfilled') {
        let body: unknown = null;
        try {
          body = await healthRes.value.json();
        } catch {
          body = null;
        }
        servicesOk = healthRes.value.ok && Boolean(body && typeof body === 'object' && (body as { ok?: unknown }).ok === true);
      }

      let killSwitch: KillSwitchState = 'unknown';
      if (killRes.status === 'fulfilled') {
        let body: unknown = null;
        try {
          body = await killRes.value.json();
        } catch {
          body = null;
        }
        killSwitch = parseKillSwitchState(killRes.value.ok, body);
      }

      setState({
        servicesOk,
        killSwitch,
        loading: false,
      });
    } catch {
      setState({
        servicesOk: false,
        killSwitch: 'unknown',
        loading: false,
      });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { ...state, refresh };
}

import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
import type { IncomingMessage } from 'node:http';

interface SovereignPrincipal {
  id: string;
  identity_type: string;
  acting_user_id: string | null;
}

interface SignalEntry {
  signal_id: string;
  active?: boolean;
  expired?: boolean;
}

interface SupabaseClientLike {
  from: (table: string) => {
    insert: (row: Record<string, unknown>) => Promise<{ error: Error | null }>;
  };
}

const { signalStatus } = require('../../services/cli_executor.ts') as {
  signalStatus: () => { signals?: SignalEntry[] };
};
const {
  createSovereignSupabaseClient,
  getAuthStatus,
} = require('../../services/supabase_client.ts') as {
  createSovereignSupabaseClient: (req: IncomingMessage) => SupabaseClientLike | null;
  getAuthStatus: (req: IncomingMessage) => Promise<{ authenticated: boolean; user?: { id: string } }>;
};
const {
  appendWorkflowEvent,
  digest,
  workflowScope,
} = require('../../../research/analytics/analysis/promotion_store.ts') as {
  appendWorkflowEvent: (input: Record<string, unknown>) => { event?: { event_id?: string; checksum?: string }; duplicate?: boolean };
  digest: (value: unknown) => string;
  workflowScope: (principal: SovereignPrincipal | undefined) => string | null;
};
const { isValidSignalId } = require('../../services/input_validator.ts') as {
  isValidSignalId: (id: unknown) => id is string;
};

interface PromotePayload {
  ok?: boolean;
  error?: string;
}

const __routeExport = {
  path: '/api/signal/promote',
  status: (payload: PromotePayload | null | undefined): number => {
    if (payload && payload.ok) return 200;
    if (payload && payload.error === 'auth_required') return 401;
    if (payload && payload.error === 'Supabase not configured') return 503;
    return 400;
  },
  handle: async (
    query: Record<string, unknown>,
    { req }: { req: IncomingMessage & { sovereignPrincipal?: SovereignPrincipal } },
  ): Promise<Record<string, unknown>> => {
    if (req.method !== 'POST') {
      return { ok: false, error: 'Method Not Allowed' };
    }

    const { signalIds } = query;
    if (!Array.isArray(signalIds) || signalIds.length === 0) {
      return { ok: false, error: 'Missing or invalid signalIds' };
    }

    const invalidIds = signalIds.filter((id) => !isValidSignalId(id));
    if (invalidIds.length > 0) {
      return { ok: false, error: 'invalid_signal_ids', rejected_signal_ids: invalidIds };
    }
    const requestedIds = [...signalIds] as string[];

    const current = signalStatus();
    const activeIds = new Set((current.signals || [])
      .filter((signal) => signal.active && !signal.expired)
      .map((signal) => signal.signal_id));
    const rejectedIds = requestedIds.filter((id) => !activeIds.has(id));
    if (rejectedIds.length > 0) {
      return {
        ok: false,
        error: 'stale_or_inactive_signals',
        rejected_signal_ids: rejectedIds,
      };
    }

    const auth = await getAuthStatus(req);
    if (!auth.authenticated || !auth.user) {
      return { ok: false, error: 'auth_required' };
    }

    const principal = req.sovereignPrincipal;
    const scopeId = workflowScope(principal) || auth.user.id;

    const sortedIds = [...requestedIds].sort();
    const idsHash = digest(sortedIds);
    const idempotencyKey = String(query.idempotency_key || `promote:signal:${idsHash}`);
    let stored: { event?: { event_id?: string; checksum?: string }; duplicate?: boolean } | undefined;
    try {
      stored = appendWorkflowEvent({
        scopeId,
        eventType: 'signal_promoted',
        idempotencyKey,
        actor: {
          principal_id: principal?.id || auth.user.id,
          identity_type: principal?.identity_type || 'user',
          acting_user_id: principal?.acting_user_id || auth.user.id,
        },
        payload: {
          signal_ids: sortedIds,
          promoted_at: new Date().toISOString(),
          source: 'dashboard',
          research_only: true,
          live_authorized: false,
        },
      });
    } catch (err) {
      console.warn('[BACKEND] Workflow promotion event failed:', err instanceof Error ? err.message : String(err));
    }

    const supabase = createSovereignSupabaseClient(req);
    if (!supabase) {
      return { ok: false, error: 'Supabase not configured' };
    }

    try {
      const { error } = await supabase
        .from('audit_events')
        .insert({
          event_type: 'SIGNAL_PROMOTION',
          user_id: auth.user.id,
          severity: 'info',
          metadata: {
            signal_ids: requestedIds,
            source: 'dashboard',
            promoted_at: new Date().toISOString(),
            checksum: stored?.event?.checksum || null,
          },
        });

      if (error) throw error;

      const sovereignIo = (globalThis as { sovereignIo?: { emit: (event: string, data: unknown) => void } }).sovereignIo;
      if (sovereignIo) {
        sovereignIo.emit('telemetry', {
          timestamp: new Date().toISOString(),
          msg: `Dashboard promoted ${requestedIds.length} signals: ${requestedIds.slice(0, 3).join(', ')}${requestedIds.length > 3 ? '...' : ''}`,
          level: 'info',
        });
      }

      return {
        ok: true,
        message: `${requestedIds.length} signal review decisions recorded; no order was executed`,
        promoted_count: requestedIds.length,
        execution_started: false,
        promotion_id: stored?.event?.event_id || null,
        duplicate: stored?.duplicate || false,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[BACKEND] Promotion persistence failed:', msg);
      return { ok: false, error: msg };
    }
  },
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

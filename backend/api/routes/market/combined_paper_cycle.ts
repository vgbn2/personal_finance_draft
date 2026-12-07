import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
import type { IncomingMessage } from 'node:http';

interface SovereignPrincipal {
  id: string;
  identity_type: string;
  acting_user_id: string | null;
}

interface WorkflowEvent {
  event_id: string;
  event_type: string;
  payload: { asset_id?: string; direction?: string };
}

const {
  appendWorkflowEvent,
  readWorkflow,
  workflowScope,
} = require('../../../research/analytics/analysis/promotion_store.ts') as {
  appendWorkflowEvent: (input: Record<string, unknown>) => { ok: boolean; duplicate?: boolean; event: WorkflowEvent; error?: string };
  readWorkflow: (filePath: unknown, scopeId: string) => { ok: boolean; events: WorkflowEvent[]; error?: string };
  workflowScope: (principal: SovereignPrincipal | undefined) => string | null;
};

interface PaperCyclePayload {
  ok?: boolean;
  error?: string;
}

const __routeExport = {
  path: '/api/combined-analysis/paper-cycle',
  status: (payload: PaperCyclePayload): number => (payload.ok ? 200 : payload.error === 'auth_required' ? 401 : 400),
  handle: async (
    query: Record<string, unknown>,
    { req }: { req: IncomingMessage & { sovereignPrincipal?: SovereignPrincipal } },
  ): Promise<Record<string, unknown>> => {
    if (req.method !== 'POST') return { ok: false, error: 'method_not_allowed' };
    const principal = req.sovereignPrincipal;
    const scopeId = workflowScope(principal);
    if (!scopeId || !principal) return { ok: false, error: 'auth_required' };
    const promotionId = String(query.promotion_id || '');
    const workflow = readWorkflow(undefined, scopeId);
    if (!workflow.ok) return workflow;
    const promotion = workflow.events.find((event) => (
      event.event_id === promotionId && event.event_type === 'combined_signal_promoted'
    ));
    if (!promotion) return { ok: false, error: 'promotion_not_found_in_principal_scope' };

    let stored;
    try {
      stored = appendWorkflowEvent({
        scopeId,
        eventType: 'combined_paper_operation',
        idempotencyKey: String(query.idempotency_key || `paper:${promotionId}`),
        actor: {
          principal_id: principal.id,
          identity_type: principal.identity_type,
          acting_user_id: principal.acting_user_id,
        },
        payload: {
          promotion_id: promotionId,
          asset_id: promotion.payload.asset_id,
          direction: promotion.payload.direction,
          mode: 'paper',
          operation: 'reviewed_signal_intent',
          live: false,
          provider_submission: false,
        },
      });
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!stored.ok) return stored;
    return {
      ok: true,
      type: 'combined_paper_operation',
      operation_id: stored.event.event_id,
      promotion_id: promotionId,
      duplicate: stored.duplicate,
      mode: 'paper',
      provider_submission: false,
      live_authorized: false,
    };
  },
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

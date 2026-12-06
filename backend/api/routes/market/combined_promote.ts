import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
import type { IncomingMessage } from 'node:http';

interface SovereignPrincipal {
  id: string;
  identity_type: string;
  acting_user_id: string | null;
}

interface CombinedEnvelope {
  ok: boolean;
  eligible: boolean;
  degraded: boolean;
  reasons?: unknown;
  asset_id: string;
  decision_at: string;
  scorecard_row: { direction: string; composite_strength: number };
  engine_version: string;
  policy_version: string;
}

const { buildCachedCombinedResearch } = require('../../../../frontend/cli/commands/research/combined.ts') as {
  buildCachedCombinedResearch: (opts: { assetId: string; decisionAt: string; timeframes: string }) => Promise<CombinedEnvelope>;
};
const {
  appendWorkflowEvent,
  digest,
  workflowScope,
} = require('../../../research/analytics/analysis/promotion_store.ts') as {
  appendWorkflowEvent: (input: Record<string, unknown>) => { ok: boolean; duplicate?: boolean; event: { event_id: string }; error?: string };
  digest: (value: unknown) => string;
  workflowScope: (principal: SovereignPrincipal | undefined) => string | null;
};

const __routeExport = {
  path: '/api/combined-analysis/promote',
  status: (payload: { ok?: boolean; error?: string }): number => (payload.ok ? 200 : payload.error === 'auth_required' ? 401 : 400),
  handle: async (
    query: Record<string, unknown>,
    { req }: { req: IncomingMessage & { sovereignPrincipal?: SovereignPrincipal } },
  ): Promise<Record<string, unknown>> => {
    if (req.method !== 'POST') return { ok: false, error: 'method_not_allowed' };
    const principal = req.sovereignPrincipal;
    const scopeId = workflowScope(principal);
    if (!scopeId || !principal) return { ok: false, error: 'auth_required' };

    const envelope = await buildCachedCombinedResearch({
      assetId: String(query.asset_id || ''),
      decisionAt: String(query.decision_at || new Date().toISOString()),
      timeframes: String(query.tf || '1h,4h,1d'),
    });
    if (!envelope.ok || !envelope.eligible || envelope.degraded) {
      return {
        ok: false,
        error: 'combined_envelope_not_eligible',
        reasons: envelope.reasons,
        envelope,
      };
    }

    const envelopeHash = digest(envelope);
    const idempotencyKey = String(query.idempotency_key || `promote:${envelopeHash}`);
    let stored;
    try {
      stored = appendWorkflowEvent({
        scopeId,
        eventType: 'combined_signal_promoted',
        idempotencyKey,
        actor: {
          principal_id: principal.id,
          identity_type: principal.identity_type,
          acting_user_id: principal.acting_user_id,
        },
        payload: {
          asset_id: envelope.asset_id,
          decision_at: envelope.decision_at,
          direction: envelope.scorecard_row.direction,
          composite_strength: envelope.scorecard_row.composite_strength,
          engine_version: envelope.engine_version,
          policy_version: envelope.policy_version,
          envelope_hash: envelopeHash,
          research_only: true,
          live_authorized: false,
        },
      });
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!stored.ok) return stored;
    return {
      ok: true,
      type: 'combined_promotion',
      promotion_id: stored.event.event_id,
      duplicate: stored.duplicate,
      paper_operation_required: true,
      live_authorized: false,
    };
  },
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

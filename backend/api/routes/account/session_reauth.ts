type SessionRiskDecision = {
  allowed?: boolean;
  action?: string;
  risk?: Record<string, unknown>;
};

type ReauthContext = {
  req?: {
    sovereignSessionRisk?: SessionRiskDecision;
  };
};

const sessionReauthRoute = {
  path: '/api/auth/session/reauth',
  status: (payload?: { ok?: boolean } | null): number => (payload && payload.ok ? 200 : 401),
  handle: (_query: Record<string, unknown> = {}, context: ReauthContext = {}) => {
    const decision = context.req?.sovereignSessionRisk;
    return {
      ok: Boolean(decision && decision.allowed),
      type: 'session_reauthentication',
      action: decision && decision.action ? decision.action : 'reauth',
      risk: (decision && decision.risk) || {
        level: 'elevated',
        reason: 'missing_session_decision',
        changed: false,
      },
    };
  },
};

export default sessionReauthRoute;

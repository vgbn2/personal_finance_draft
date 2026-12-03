const { getStatus } = require('../../../../shared/lib/runtime/run_loop.js') as {
  getStatus: () => Record<string, unknown>;
};

interface RunStatusPayload {
  ok?: boolean;
}

module.exports = {
  path: '/api/run/status',
  status: (payload: RunStatusPayload | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (): { ok: true; loops: Record<string, unknown> } => {
    const loops = getStatus();
    return { ok: true, loops };
  },
};

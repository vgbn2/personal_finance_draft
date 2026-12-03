const { backendCombinedResearch } = require('../../services/cli_executor.ts') as {
  backendCombinedResearch: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface CombinedPayload {
  type?: string;
}

module.exports = {
  path: '/api/combined-analysis',
  status: (payload: CombinedPayload | null | undefined): number => (
    payload && payload.type === 'combined_research' ? 200 : 503
  ),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => backendCombinedResearch(query),
};

const { quoteSources } = require('../../services/cli_executor.ts') as {
  quoteSources: (query: Record<string, unknown>) => Record<string, unknown>;
};

interface QuoteSourcesPayload {
  type?: string;
  available?: boolean;
  ok?: boolean;
}

module.exports = {
  path: '/api/quotes/status',
  status: (payload: QuoteSourcesPayload | null | undefined): number => (
    payload && payload.type === 'quote_sources'
      ? 200
      : (payload && payload.available !== false && payload.ok !== false ? 200 : 503)
  ),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => quoteSources(query),
};

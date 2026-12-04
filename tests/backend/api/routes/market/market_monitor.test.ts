const test = require('node:test');
const assert = require('node:assert/strict');
const { createMarketMonitorService } = require('../../../../../backend/data/ingestion/streaming/monitor_service.ts');
const { createMarketMonitorRoute } = require('../../../../../backend/api/routes/market/market_monitor.ts');

function fixtureSnapshot() {
  return {
    schema_version: 1, policy_version: 'global-market-monitor-v1', universe_policy_version: 'configured-market-universe-v1',
    generated_at: '2026-07-27T00:00:00.000Z', snapshot_duration_ms: 2, storage_mode: 'canonical',
    counts: {
      configured_price_bearing_total: 3, price_bearing_total: 3, excluded_price_bearing_total: 0,
      not_price_bearing_total: 0, exclusion_entries: 0,
      freshness: { fresh: 1, delayed: 1, stale: 1, missing: 0, invalid: 0 },
      provider: { reachable: 1, degraded: 0, unreachable: 0, unknown: 2 }, update: { idle: 2, queued: 0, running: 1, succeeded: 0, failed: 0 },
    },
    rows: [
      { instrument_id: 'crypto:BTCUSDT', symbol: 'BTCUSDT', family: 'crypto', freshness_state: 'fresh', provider_state: 'reachable', update_state: 'idle' },
      { instrument_id: 'crypto:ETHUSDT', symbol: 'ETHUSDT', family: 'crypto', freshness_state: 'delayed', provider_state: 'unknown', update_state: 'running' },
      { instrument_id: 'equities:AAPL', symbol: 'AAPL', family: 'equities', freshness_state: 'stale', provider_state: 'unknown', update_state: 'idle' },
    ], exclusions: [],
  };
}

test('market-monitor route exposes its actual path, status classification, and service response', async () => {
  const service = createMarketMonitorService({ loadConfig: async () => ({}), buildSnapshot: async () => fixtureSnapshot() });
  const route = createMarketMonitorRoute(service);
  assert.equal(route.path, '/api/market/monitor');
  assert.equal(route.status({ ok: true }), 200);
  assert.equal(route.status({ ok: false, error_code: 'invalid_limit' }), 400);
  assert.equal(route.status({ ok: false, error_code: 'market_monitor_unavailable' }), 503);
  const response = await route.handle({ family: 'crypto', limit: '1' });
  assert.equal(route.status(response), 200);
  assert.equal(response.ok, true);
  assert.equal(response.rows[0]!.symbol, 'BTCUSDT');
});

// The source tests route.handle directly through the CLI adapter and do not require HTTP transport.

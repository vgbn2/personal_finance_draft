const assert = require('node:assert/strict');
const test = require('node:test');
const scorecardRoute = require('../../../../../backend/api/routes/market/scorecard.ts');
const combinedRoute = require('../../../../../backend/api/routes/market/combined_analysis.ts');
const signalRoute = require('../../../../../backend/api/routes/market/signal.ts');
const biasRoute = require('../../../../../backend/api/routes/market/bias.ts');

test('research routes retain their source paths and status decisions', () => {
  assert.equal(scorecardRoute.path, '/api/scorecard');
  assert.equal(scorecardRoute.status({ ok: true, rows: [] }), 200);
  assert.equal(scorecardRoute.status({ ok: false, error_code: 'invalid_timeframe' }), 400);
  assert.equal(scorecardRoute.status({ ok: false, error_code: 'scorecard_worker_error' }), 503);
  assert.equal(scorecardRoute.status(null), 503);
  assert.equal(combinedRoute.path, '/api/combined-analysis');
  assert.equal(combinedRoute.status({ type: 'combined_research' }), 200);
  assert.equal(combinedRoute.status({ type: 'error' }), 503);
  assert.equal(signalRoute.path, '/api/signal');
  assert.equal(signalRoute.status({ ok: true }), 200);
  assert.equal(signalRoute.status({ ok: false }), 503);
  assert.equal(biasRoute.path, '/api/bias');
  assert.equal(biasRoute.status({ error_code: 'invalid_symbol', ok: false }), 400);
  assert.equal(biasRoute.status({ ok: true }), 200);
  assert.equal(biasRoute.status({ ok: false }), 503);
});

test('scorecard route returns the real recorded schema-v3 catalog', async () => {
  const response = await scorecardRoute.handle({ schema: '3', fixture: 'all-recorded' });
  assert.equal(response.ok, true);
  assert.equal(response.fixture_id, 'all-recorded');
  assert.deepEqual(response.counts, { rows: 7, eligible: 0, degraded: 4, excluded: 3, recorded_provider_envelopes: 7 });
  assert.equal(response.research_only, true);
  assert.equal(response.decision_ready, false);
});

test('invalid scorecard fixture and invalid bias symbol fail without provider access', async () => {
  const scorecard = await scorecardRoute.handle({ schema: '3', fixture: 'unknown' });
  assert.equal(scorecard.ok, false);
  assert.ok('error_code' in scorecard);
  assert.equal(scorecard.error_code, 'invalid_fixture');
  const bias = await biasRoute.handle({ symbol: '../secrets' });
  assert.equal(bias.ok, false);
  assert.equal(bias.error_code, 'invalid_symbol');
  assert.equal(biasRoute.status(bias), 400);
});

test('signal route rejects path traversal before reading reports', () => {
  const response = signalRoute.handle({ model_report: '../../outside.json' });
  assert.equal(response.ok, false);
  assert.ok('error' in response);
  assert.match(String(response.error), /Path traversal denied/);
});

test('combined analysis route defaults through the real cached research service', async () => {
  const response = await combinedRoute.handle({});
  assert.equal(response.type, 'combined_research');
  assert.equal(response.research_only, true);
});

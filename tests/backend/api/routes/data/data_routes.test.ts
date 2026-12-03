import assert from 'node:assert/strict';
import test from 'node:test';
import dataSummaryRoute from '../../../../../backend/api/routes/data/data_summary.ts';
import indicatorsRoute from '../../../../../backend/api/routes/data/indicators.ts';
import universeRoute from '../../../../../backend/api/routes/data/universe.ts';
import quotesRoute from '../../../../../backend/api/routes/data/quotes.ts';
import cacheListRoute from '../../../../../backend/api/routes/data/cache_list.ts';

test('data routes preserve source paths, universe path omission, and status mappings', () => {
  assert.equal(dataSummaryRoute.path, '/api/data/summary');
  assert.equal(indicatorsRoute.path, '/api/indicators');
  assert.equal('path' in universeRoute, false);
  assert.equal(quotesRoute.path, '/api/quotes/status');
  assert.equal(cacheListRoute.path, '/api/cache/list');
  for (const route of [dataSummaryRoute, indicatorsRoute, universeRoute]) {
    assert.equal(route.status({ available: true, ok: true }), 200);
    assert.equal(route.status({ available: false, ok: true }), 503);
    assert.equal(route.status(null), 503);
  }
  assert.equal(quotesRoute.status({ type: 'quote_sources', ok: false }), 200);
  assert.equal(quotesRoute.status({ ok: true }), 200);
  assert.equal(quotesRoute.status({ available: false }), 503);
  assert.equal(cacheListRoute.status({ ok: true }), 200);
  assert.equal(cacheListRoute.status({ ok: false }), 500);
  assert.equal(cacheListRoute.status(null), 500);
});

test('summary handler rejects a disallowed explicit snapshot path before subprocess work', () => {
  const response = dataSummaryRoute.handle({ input: '../../outside/snapshot.json' });
  assert.equal(response.ok, false);
  assert.ok('error' in response);
  assert.match(String(response.error), /Path traversal denied/);
});

test('cache-list handler observes the existing local cache without creating it', () => {
  const response = cacheListRoute.handle();
  assert.equal(response.ok, true);
  assert.ok(Array.isArray(response.files));
});

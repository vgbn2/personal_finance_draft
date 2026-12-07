const assert = require('node:assert/strict');
const test = require('node:test');
const correlationRoute = require('../../../../../backend/api/routes/market/correlation.ts');
const statsRoute = require('../../../../../backend/api/routes/market/stats.ts');
const { BACKEND_CANDIDATES, CLI_CANDIDATES } = require('../../../../../backend/services/runtime/paths.ts');

test('statistics route descriptors preserve source paths and status rules', () => {
  assert.equal(correlationRoute.path, '/api/correlation');
  assert.equal(correlationRoute.status({ ok: true }), 200);
  assert.equal(correlationRoute.status({ ok: false }), 503);
  assert.equal(correlationRoute.status(null), 503);
  assert.equal(statsRoute.path, '/api/backend/stats');
  assert.equal(statsRoute.status({ available: true, ok: true }), 200);
  assert.equal(statsRoute.status({ available: false, ok: true }), 503);
  assert.equal(statsRoute.status(null), 503);
});

test('correlation route denies disallowed explicit input before invoking executors', () => {
  const response = correlationRoute.handle({ input: '../../outside/market.json' });
  assert.equal(response.ok, false);
  assert.ok('error' in response);
  assert.match(String(response.error), /Path traversal denied/);
});

test('stats route calculates local equity statistics from an explicit equity curve', (t: any) => {
  const backendCandidates = BACKEND_CANDIDATES.splice(0);
  const cliCandidates = CLI_CANDIDATES.splice(0);
  t.after(() => {
    BACKEND_CANDIDATES.push(...backendCandidates);
    CLI_CANDIDATES.push(...cliCandidates);
  });
  const response = statsRoute.handle({ equity: '100,110,99' });
  assert.equal(response.ok, true);
  assert.ok('source' in response && 'observations' in response && 'cumulative_return' in response);
  assert.equal(response.source, 'local_equity_curve');
  assert.equal(response.observations, 3);
  assert.equal(response.cumulative_return, -0.01);
});

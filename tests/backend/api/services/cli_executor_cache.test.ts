const assert = require('node:assert/strict');
const test = require('node:test');
const {
  MEMORY_CACHE,
  SCORECARD_CACHE,
  SCORECARD_CACHE_MAX_ENTRIES,
  SCORECARD_CACHE_TTL_MS,
  MEMORY_CACHE_TTL_MS,
  runScorecardWorker,
  withCache,
  withScorecardCache,
} = require('../../../../backend/api/services/cli_executor_cache.ts');

test('executor exposes the complete cache and command surface', async () => {
  const executor = require('../../../../backend/api/services/cli_executor_cache.ts');
  assert.equal(Object.keys(executor).length, 12);
  assert.equal(typeof executor.locateBackendBinary, 'function');
  assert.equal(typeof executor.locateNodeCli, 'function');
  assert.equal(typeof executor.runBackend, 'function');
  assert.equal(typeof executor.runNodeCli, 'function');
});

test('synchronous cache preserves sorted object keys and cached marker behavior', () => {
  const key = `cache-test:${Date.now()}`;
  let calls = 0;
  const first = withCache({ b: 2, a: 1 }, () => { calls++; return { value: key }; });
  const second = withCache({ a: 1, b: 2 }, () => { calls++; return { value: 'unexpected' }; });
  assert.deepEqual(first, { value: key });
  assert.deepEqual(second, { value: key, from_memory_cache: true });
  assert.equal(calls, 1);
  assert.equal(MEMORY_CACHE_TTL_MS, 5000);
  MEMORY_CACHE.delete('{"a":1,"b":2}');
});

test('scorecard cache coalesces in-flight work, caches rejection payloads, and bounds entries', async () => {
  let calls = 0;
  const key = `scorecard-cache-test:${Date.now()}`;
  const producer = async () => { calls++; await Promise.resolve(); return { ok: true, value: 7 }; };
  const [first, second] = await Promise.all([withScorecardCache(key, producer), withScorecardCache(key, producer)]);
  assert.equal(calls, 1);
  assert.deepEqual(first, { ok: true, value: 7 });
  assert.deepEqual(second, { ok: true, value: 7, from_memory_cache: true });
  assert.equal(SCORECARD_CACHE_TTL_MS, 30000);
  assert.equal(SCORECARD_CACHE_MAX_ENTRIES, 32);

  const errorKey = `${key}:error`;
  const rejected = await withScorecardCache(errorKey, async () => { throw new Error('expected failure'); });
  assert.deepEqual(rejected, { ok: false, type: 'scorecard', error: 'expected failure' });
  SCORECARD_CACHE.delete(key);
  SCORECARD_CACHE.delete(errorKey);
});

test('real worker executes recorded schema-v3 scorecard without touching live data', async () => {
  const result = await runScorecardWorker(['--schema', '3', '--fixture', 'all-recorded']);
  assert.equal(result.ok, true);
  assert.equal(result.fixture_id, 'all-recorded');
  assert.deepEqual(result.counts, { rows: 7, eligible: 0, degraded: 4, excluded: 3, recorded_provider_envelopes: 7 });
  assert.equal(result.research_only, true);
  assert.equal(result.decision_ready, false);
});

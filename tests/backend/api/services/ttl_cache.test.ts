const assert = require('node:assert/strict');
const test = require('node:test');

async function loadCacheModule() {
  return import(`../../../../backend/api/services/ttl_cache.ts?fresh=${Date.now()}-${Math.random()}`);
}

test('cached values are reused when cache is enabled', async () => {
  delete process.env.SOVEREIGN_DISABLE_CACHE;
  process.env.SOVEREIGN_CACHE_TTL_MS = '30000';
  process.env.SOVEREIGN_CACHE_MAX_ENTRIES = '2';

  const { cached, cacheStats } = await loadCacheModule();
  let calls = 0;
  const first = await cached('alpha', 30000, async () => {
    calls += 1;
    return { value: 'first' };
  });
  const second = await cached('alpha', 30000, async () => {
    calls += 1;
    return { value: 'second' };
  });

  assert.deepEqual(first, { value: 'first' });
  assert.deepEqual(second, { value: 'first' });
  assert.equal(calls, 1);
  assert.equal(cacheStats().entries >= 1, true);
  assert.deepEqual({ calls, entries: cacheStats().entries, enabled: cacheStats().enabled }, {
    calls: 1,
    entries: 1,
    enabled: true,
  });
});

test('cache can be disabled for strict freshness checks', async () => {
  process.env.SOVEREIGN_DISABLE_CACHE = '1';
  const { cached, cacheStats } = await loadCacheModule();
  let calls = 0;
  const first = await cached('beta', 30000, async () => ++calls);
  const second = await cached('beta', 30000, async () => ++calls);

  assert.equal(first, 1);
  assert.equal(second, 2);
  assert.equal(calls, 2);
  assert.equal(cacheStats().enabled, false);
  assert.equal(cacheStats().entries, 0);
  delete process.env.SOVEREIGN_DISABLE_CACHE;
});

test('failed loads are not cached and simultaneous loads are not deduplicated', async () => {
  delete process.env.SOVEREIGN_DISABLE_CACHE;
  const { cached } = await loadCacheModule();
  await assert.rejects(cached('failure', 30000, async () => { throw new Error('load failed'); }), /load failed/);

  let calls = 0;
  const loader = async () => {
    calls += 1;
    await Promise.resolve();
    return calls;
  };
  const results = await Promise.all([cached('parallel', 30000, loader), cached('parallel', 30000, loader)]);
  assert.deepEqual(results, [2, 2]);
  assert.equal(calls, 2);
});

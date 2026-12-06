const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { mkdtemp, mkdir, copyFile, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

test('real HTTP JSON, cache hit and status error retain source behavior offline', async () => {
  const root = await mkdtemp(join(tmpdir(), 'finance-http-'));
  const modulePath = join(root, 'backend/data/providers/common.ts');
  await mkdir(join(root, 'backend/data/providers'), { recursive: true });
  await copyFile(new URL('../../../../backend/data/providers/common.ts', pathToFileURL(__filename).href), modulePath);
  const { cachedFetch, fetchJson, API_CACHE_DIR } = await import(pathToFileURL(modulePath).href) as typeof import('../../../../backend/data/providers/common.ts');
  let requests = 0;
  const server = createServer((request, response) => {
    requests += 1;
    assert.equal(request.headers.accept, 'application/json');
    assert.equal(request.headers['user-agent'], 'sovereign-market-ingestor/2.0');
    response.writeHead(request.url === '/error' ? 503 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ bars: [1, 2, 3] }));
  });
  const originalEnv = process.env.SOVEREIGN_ENABLE_RAW_HTTP_DISK_CACHE;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    delete process.env.SOVEREIGN_ENABLE_RAW_HTTP_DISK_CACHE;
    assert.deepEqual(await fetchJson(`${base}/bars`), { bars: [1, 2, 3] });
    await assert.rejects(readdir(API_CACHE_DIR), { code: 'ENOENT' });
    process.env.SOVEREIGN_ENABLE_RAW_HTTP_DISK_CACHE = 'true';
    assert.deepEqual(await fetchJson(`${base}/bars?api_key=offline-fixture`), { bars: [1, 2, 3] });
    const cached = await cachedFetch(`${base}/bars?api_key=different-fixture`);
    assert.ok('from_cache' in cached && cached.from_cache);
    assert.deepEqual(await cached.json(), { bars: [1, 2, 3] });
    assert.equal(requests, 2);
    assert.match((await readdir(API_CACHE_DIR))[0]!, /^[a-f0-9]{48}\.json$/);
    await assert.rejects(fetchJson(`${base}/error`), /failed: 503/);
    console.log('loopback HTTP -> real JSON -> opt-in cache -> cache hit; requests=3; HTTP 503 rejects');
  } finally {
    if (originalEnv === undefined) delete process.env.SOVEREIGN_ENABLE_RAW_HTTP_DISK_CACHE;
    else process.env.SOVEREIGN_ENABLE_RAW_HTTP_DISK_CACHE = originalEnv;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
type Provider = Record<string, any>;
type FetchHandler = (url: URL) => unknown | Promise<unknown>;

async function withTemporaryProvider(
  run: (provider: Provider) => Promise<void>,
  handleFetch: FetchHandler,
  prepareRoot?: (root: string) => Promise<void>,
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'coingecko-'));
  const providerDir = path.join(root, 'backend/data/providers');
  const cryptoDir = path.join(providerDir, 'crypto_exchanges');
  const runtimeDir = path.join(root, 'backend/services/runtime');
  await fs.mkdir(cryptoDir, { recursive: true });
  await fs.mkdir(runtimeDir, { recursive: true });
  await fs.copyFile(
    new URL('../../../../../backend/data/providers/crypto_exchanges/coingecko.ts', pathToFileURL(__filename).href),
    path.join(cryptoDir, 'coingecko.ts'),
  );
  await fs.copyFile(
    new URL('../../../../../backend/data/providers/common.ts', pathToFileURL(__filename).href),
    path.join(providerDir, 'common.ts'),
  );
  await fs.copyFile(
    new URL('../../../../../backend/services/runtime/paths.ts', pathToFileURL(__filename).href),
    path.join(runtimeDir, 'paths.ts'),
  );
  await fs.copyFile(
    new URL('../../../../../backend/services/runtime/config_loader.ts', pathToFileURL(__filename).href),
    path.join(runtimeDir, 'config_loader.ts'),
  );
  await prepareRoot?.(root);

  const originalFetch = globalThis.fetch;
  const requests: URL[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    requests.push(url);
    return new Response(JSON.stringify(await handleFetch(url)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const moduleUrl = pathToFileURL(path.join(cryptoDir, 'coingecko.ts'));
    moduleUrl.searchParams.set('test-instance', String(Math.random()));
    const provider = await import(moduleUrl.href) as Provider;
    await run(provider);
    return requests;
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('resolveCoinGeckoId resolves the frozen pair symbols via explicit overrides (no network)', async () => {
  await withTemporaryProvider(async (cg) => {
    assert.equal(await cg.resolveCoinGeckoId('POLUSDT'), 'polygon-ecosystem-token');
    assert.equal(await cg.resolveCoinGeckoId('SUIUSDT'), 'sui');
    assert.equal(await cg.resolveCoinGeckoId('PEPEUSDT'), 'pepe');
    assert.equal(await cg.resolveCoinGeckoId('BTCUSDT'), 'bitcoin');
    // Bare ticker (no quote suffix) also resolves.
    assert.equal(await cg.resolveCoinGeckoId('POL'), 'polygon-ecosystem-token');
  }, () => {
    throw new Error('network should not be called for overridden symbols');
  });
});

test('fetchCoinGeckoBaseCandles maps market_chart prices to OHLCV base candles', async () => {
  const t0 = Date.UTC(2026, 0, 1);
  const dayMs = 86400000;
  const fakeChart = {
    prices: [[t0, 0.50], [t0 + dayMs, 0.55], [t0 + 2 * dayMs, 0.48]],
    total_volumes: [[t0, 1000], [t0 + dayMs, 2000], [t0 + 2 * dayMs, 1500]],
  };

  const requests = await withTemporaryProvider(async (cg) => {
    const candles = await cg.fetchCoinGeckoBaseCandles('POLUSDT', 365);
    assert.equal(candles.length, 3);
    const first = candles[0]!;
    assert.equal(first.openTime, t0);
    // Single-price synthesis: open=high=low=close=price.
    assert.equal(first.open, 0.50);
    assert.equal(first.high, 0.50);
    assert.equal(first.low, 0.50);
    assert.equal(first.close, 0.50);
    assert.equal(first.volume, 1000);
    // Sorted ascending by openTime.
    assert.ok(candles[0]!.openTime < candles[1]!.openTime);
  }, (url) => {
    // Override resolves POLUSDT -> polygon-ecosystem-token.
    assert.match(url.href, /coins\/polygon-ecosystem-token\/market_chart/);
    return fakeChart;
  });
  assert.equal(requests.length, 1);
});

test('history uses the cached id map and retains source record fields and defaults', async () => {
  const t0 = Date.UTC(2026, 0, 1);
  const requests = await withTemporaryProvider(async (cg) => {
    const map = await cg.getCoinGeckoIdMap();
    assert.deepEqual(map, { demo: 'demo-coin' });
    const records = await cg.fetchCoinGeckoHistory('demo');
    assert.deepEqual(records, [{
      family: 'crypto',
      provider: 'coingecko',
      symbol: 'DEMO',
      timestamp: new Date(t0).toISOString(),
      price: 2,
      market_cap: 20,
      volume_24h: 3,
      source: 'coingecko-api',
    }]);
  }, (url) => {
    if (url.pathname.endsWith('/coins/list')) return [{ id: 'demo-coin', symbol: 'demo' }];
    assert.equal(url.searchParams.get('days'), '30');
    return { prices: [[t0, 2]], market_caps: [[t0, 20]], total_volumes: [[t0, 3]] };
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[0]!.pathname, '/api/v3/coins/list');
  assert.equal(requests[1]!.pathname, '/api/v3/coins/demo-coin/market_chart');
});

test('mcap series filters invalid values and keeps the last point per UTC day', async () => {
  const t0 = Date.UTC(2026, 0, 1);
  await withTemporaryProvider(async (cg) => {
    assert.deepEqual(await cg.fetchCoinGeckoMcapSeries('BTCUSDT'), new Map([
      ['2026-01-01', 12],
    ]));
  }, (url) => {
    assert.equal(url.searchParams.get('days'), '365');
    return {
      market_caps: [[t0, 10], [t0 + 3600000, 12], [t0 + 7200000, 0], [t0 + 10800000, Number.NaN]],
    };
  });
});

test('unknown symbols fail and stale ID maps refresh from the list endpoint', async () => {
  let listRequests = 0;
  await withTemporaryProvider(async (cg) => {
    await assert.rejects(cg.resolveCoinGeckoId('UNKNOWNUSDT'), /Could not find ID for symbol: UNKNOWNUSDT \(base: UNKNOWN\)/);
  }, (url) => {
    if (url.pathname.endsWith('/coins/list')) {
      listRequests += 1;
      return [];
    }
    throw new Error(`Unexpected CoinGecko request: ${url.href}`);
  }, async (root) => {
    const cacheDir = path.join(root, 'storage/data/cache');
    const mapPath = path.join(cacheDir, 'coingecko_id_map.json');
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(mapPath, JSON.stringify({ unknown: 'stale-id' }));
    const stale = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await fs.utimes(mapPath, stale, stale);
  });
  assert.equal(listRequests, 1);
});

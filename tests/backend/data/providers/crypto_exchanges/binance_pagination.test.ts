const assert = require('node:assert/strict');
const test = require('node:test');
const { fetchBinanceBaseCandles } = require('../../../../../backend/data/providers/crypto_exchanges/binance.ts');

for (const bounded of [false, true]) {
  test(`Binance ${bounded ? 'bounded two-call ceiling' : 'unbounded backward pagination'} retains request windows`, async () => {
    const originalFetch = globalThis.fetch;
    const requests: URL[] = [];
    const originalCache = process.env.SOVEREIGN_ENABLE_RAW_HTTP_DISK_CACHE;
    delete process.env.SOVEREIGN_ENABLE_RAW_HTTP_DISK_CACHE;
    globalThis.fetch = async (input) => {
      const url = new URL(String(input));
      requests.push(url);
      const end = Number(url.searchParams.get('endTime'));
      const limit = Number(url.searchParams.get('limit'));
      return Response.json(Array.from({ length: limit }, (_, index) => [
        end - (limit - index - 1) * 1000, '1', '2', '0.5', '1.5', '10',
      ]));
    };
    try {
      const result = await fetchBinanceBaseCandles('btcusdt', 2500, '5m', bounded ? 1 : null, 10_000_000);
      assert.equal(requests.length, bounded ? 2 : 3);
      assert.equal(result.length, bounded ? 2000 : 2500);
      assert.equal(requests[1]!.searchParams.get('endTime'), '9000999');
      if (!bounded) {
        assert.equal(requests[2]!.searchParams.get('endTime'), '8001998');
        assert.equal(requests[2]!.searchParams.get('limit'), '500');
      }
      assert.equal(new Set(result.map((bar: Record<string, any>) => bar.openTime)).size, result.length);
      assert.ok(result.every((bar: Record<string, any>, index: number) => index === 0 || result[index - 1]!.openTime < bar.openTime));
      console.log(`Binance fixture -> ${requests.length} backward requests -> ${result.length} ascending bars; bounded=${bounded}`);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalCache === undefined) delete process.env.SOVEREIGN_ENABLE_RAW_HTTP_DISK_CACHE;
      else process.env.SOVEREIGN_ENABLE_RAW_HTTP_DISK_CACHE = originalCache;
    }
  });
}

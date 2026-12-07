const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchPaginated, providerMaxBarsFor } = require('../../../../backend/data/ingestion/backfill.ts');

const DAY_MS = 24 * 60 * 60 * 1000;

test('crypto 5m backfill uses bounded 1000-bar chunks and returns unique ascending bars', async () => {
  const calls: Array<{ limit: number; timeframe: string; start: number; end: number }> = [];
  const end = Date.UTC(2026, 0, 20);
  const result = await fetchPaginated('BTCUSDT', '5m', 10, 'crypto', async (_symbol: string, limitArg: unknown, timeframeArg: unknown, startArg: unknown, finishArg: unknown) => {
    const limit = limitArg as number;
    const timeframe = timeframeArg as string;
    const start = startArg as number;
    const finish = finishArg as number;
    calls.push({ limit, timeframe, start, end: finish });
    const count = Math.max(1, Math.floor((finish - start) / (5 * 60 * 1000)));
    return Array.from({ length: Math.min(count, 3) }, (_, index) => ({ openTime: start + index * 300_000, open: 10, high: 11, low: 9, close: 10, volume: 1 }));
  }, end);

  assert.equal(providerMaxBarsFor('crypto'), 1000);
  assert.ok(calls.length >= 3);
  assert.ok(calls.every((call) => call.limit === 1000 && call.timeframe === '5m'));
  assert.ok(result.every((bar: Record<string, any>, index: number) => index === 0 || bar.openTime > result[index - 1]!.openTime));
  assert.equal(result.backfillMeta?.fetched_bars, result.length);
  assert.equal(result.backfillMeta?.requested_start_ts, end - 10 * DAY_MS);
});

test('equity 5m backfill passes its provider argument order and catches chunk failure', async () => {
  const end = Date.UTC(2026, 0, 20);
  const calls: unknown[][] = [];
  const result = await fetchPaginated('AAPL', '5m', 1, 'equities', async (...args: unknown[]): Promise<Array<{ openTime: number; open: number; high: number; low: number; close: number; volume: number }>> => {
    calls.push(args);
    throw new Error('provider unavailable');
  }, end);

  assert.deepEqual(calls[0], ['AAPL', '5m', 10000, end - DAY_MS, end]);
  assert.equal(result.backfillMeta?.chunks?.length, 0);
  assert.equal(result.length, 0);
  assert.equal(providerMaxBarsFor('equities'), 10000);
});

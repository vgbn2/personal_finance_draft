const { pathToFileURL: __pathToFileURL } = require('node:url');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  buildPriceSeries,
  inferWinner,
  gammaFinalPrice,
  writePolymarketArchiveChunk,
} = require('../../../../backend/data/storage/polymarket_history.ts');

const {
  runPolymarketBacktest,
  runPolymarketOrderbookLiteBackfill,
  signalLowProbDip,
  signalMeanRevert,
} = require('../../../../frontend/cli/commands/trade/polymarket_backtest.ts');

function tempArchive(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'polybt-'));
}

const points = [
  { timestamp: '2025-01-01T00:00:00.000Z', price: 0.5 },
  { timestamp: '2025-01-02T00:00:00.000Z', price: 0.48 },
  { timestamp: '2025-01-03T00:00:00.000Z', price: 0.52 },
  { timestamp: '2025-01-04T00:00:00.000Z', price: 0.51 },
  { timestamp: '2025-01-05T00:00:00.000Z', price: 0.1 },
];

test('signalLowProbDip fires when first price is below threshold', () => {
  const entry = signalLowProbDip([
    { timestamp: '2025-01-01T00:00:00.000Z', price: 0.08 },
    { timestamp: '2025-01-02T00:00:00.000Z', price: 0.12 },
    { timestamp: '2025-01-03T00:00:00.000Z', price: 0.2 },
  ], { entryThreshold: 0.15 });
  assert.ok(entry !== null);
  assert.ok(entry!.price <= 0.15);
  assert.equal(entry!.timestamp, '2025-01-01T00:00:00.000Z');
});

test('signalLowProbDip returns null when all early prices exceed threshold', () => {
  assert.equal(signalLowProbDip([
    { timestamp: '2025-01-01T00:00:00.000Z', price: 0.5 },
    { timestamp: '2025-01-02T00:00:00.000Z', price: 0.6 },
    { timestamp: '2025-01-03T00:00:00.000Z', price: 0.7 },
  ], { entryThreshold: 0.15 }), null);
});

test('signalLowProbDip enters on first threshold crossing, not cheapest future point', () => {
  const entry = signalLowProbDip([
    { timestamp: '2025-01-01T00:00:00.000Z', price: 0.2 },
    { timestamp: '2025-01-02T00:00:00.000Z', price: 0.14 },
    { timestamp: '2025-01-03T00:00:00.000Z', price: 0.05 },
    { timestamp: '2025-01-04T00:00:00.000Z', price: 0.13 },
  ], { entryThreshold: 0.15 });
  assert.equal(entry?.timestamp, '2025-01-02T00:00:00.000Z');
  assert.equal(entry?.price, 0.14);
});

test('signalMeanRevert returns null when no dip below MA - 1std', () => {
  assert.equal(signalMeanRevert(Array.from({ length: 5 }, (_, i) => ({
    timestamp: new Date(Date.parse('2025-01-01') + i * 86400000).toISOString(),
    price: 0.5,
  }))), null);
});

test('signalMeanRevert fires when a price dips below MA - std', () => {
  const entry = signalMeanRevert(points);
  assert.ok(entry !== null, 'Expected a dip entry');
  assert.ok(entry!.price <= 0.12, 'Entry price should be at the dip');
});

test('signalMeanRevert only uses prices available at each decision point', () => {
  const series = [0.5, 0.51, 0.49, 0.5, 0.41, 0.4].map((price, i) => ({
    timestamp: new Date(Date.parse('2025-02-01') + i * 86400000).toISOString(),
    price,
  }));
  const mutated = series.map((point, index) => index === series.length - 1 ? { ...point, price: 0.99 } : point);
  const entry = signalMeanRevert(series);
  const changed = signalMeanRevert(mutated);
  assert.notEqual(entry, null);
  assert.deepEqual(entry, changed, 'future-only changes must not affect the entry point');
});

test('buildPriceSeries converts raw CLOB points and filters invalid prices', () => {
  const series = buildPriceSeries([
    { t: 1700000000, p: '0.15' }, { t: 1700086400, p: '0.20' },
    { t: 1700172800, p: '1.5' }, { t: 1699913600, p: '0.10' },
  ]);
  assert.equal(series.length, 3);
  assert.equal(series[0]?.price, 0.1);
  assert.equal(series[1]?.price, 0.15);
  assert.equal(typeof series[0]?.timestamp, 'string');
});

test('inferWinner returns YES from bestAsk >= 0.9', () => {
  const yes = inferWinner({ bestAsk: '1', outcomePrices: '["0.5","0.5"]' });
  assert.equal(yes.yesWon, true);
  assert.equal(yes.resolutionPrice, 1);
  assert.equal(yes.confidence, 'high');
});

test('inferWinner returns NO from bestAsk <= 0.1', () => {
  const no = inferWinner({ bestAsk: '0.02', outcomePrices: '["0.02","0.98"]' });
  assert.equal(no.yesWon, false);
  assert.equal(no.resolutionPrice, 0);
});

test('inferWinner falls back to outcomePrices when bestAsk is ambiguous', () => {
  const fallback = inferWinner({ bestAsk: '0.5', outcomePrices: '["0.97","0.03"]' });
  assert.equal(fallback.yesWon, true);
  assert.equal(fallback.confidence, 'low');
});

test('gammaFinalPrice parses outcomePrices JSON string', () => {
  assert.equal(gammaFinalPrice({ outcomePrices: '["0.08","0.92"]' }), 0.08);
  assert.equal(gammaFinalPrice({ outcomePrices: '["0.5","0.5"]' }), 0.5);
  assert.equal(gammaFinalPrice({}), null);
});

test('runPolymarketBacktest produces correct P&L report with fixture data', async () => {
  const fixtureMarkets = [
    { id: 'mkt-001', question: 'Will BTC exceed $100k?', endDate: '2025-03-01T00:00:00.000Z', tokens: [{ outcome: 'Yes', token_id: 'token-abc' }, { outcome: 'No', token_id: 'token-xyz' }], bestAsk: '1' },
    { id: 'mkt-002', question: 'Will ETH flip BTC?', endDate: '2025-02-01T00:00:00.000Z', tokens: [{ outcome: 'Yes', token_id: 'token-def' }], bestAsk: '0.02' },
  ];
  const fixtureHistory: Record<string, { t: number; p: number }[]> = {
    'token-abc': [{ t: 1700000000, p: 0.08 }, { t: 1700086400, p: 0.12 }, { t: 1700172800, p: 0.09 }],
    'token-def': [{ t: 1700000000, p: 0.05 }, { t: 1700086400, p: 0.1 }, { t: 1700172800, p: 0.07 }],
  };
  const result = await runPolymarketBacktest({
    strategy: 'low_prob_dip', entryThreshold: 0.15,
    _fetchMarkets: async () => ({ ok: true, source: 'fixture', data: fixtureMarkets }),
    _fetchHistory: async (tokenId: string) => ({ ok: true, source: 'fixture', data: fixtureHistory[tokenId] ?? [] }),
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.strategy, 'low_prob_dip');
  assert.equal(result.trades, 2, 'Both markets should trigger a trade below 0.15 threshold');
  assert.equal(result.wins, 1, 'Only mkt-001 (YES won) should be a win');
  assert.equal(result.losses, 1);
  assert.ok(result.totalPnl > 0);
  assert.equal(typeof result.winRate, 'number');
  assert.equal(result.results.length, 2);
  assert.notEqual(result.results[0]?.pnl, undefined);
  assert.ok(result.totalExecutionCost > 0);
  assert.ok(result.grossPnl > result.totalPnl);
});

test('runPolymarketBacktest replays from local archive without live fetch', async () => {
  const root = tempArchive();
  try {
    writePolymarketArchiveChunk({ markets: [{ id: 'mkt-archive', question: 'Will archive replay work?', endDate: '2026-02-01T00:00:00.000Z', tokens: [{ outcome: 'Yes', token_id: 'tok-archive' }], bestAsk: '1', volume: 5000 }], tokenId: 'tok-archive', prices: [{ t: 1700000000, p: 0.08 }, { t: 1700086400, p: 0.3 }] }, { root });
    const result = await runPolymarketBacktest({
      archiveRoot: root, strategy: 'low_prob_dip', maxMarkets: 1, entryThreshold: 0.15,
      _fetchHistory: async () => { throw new Error('live history fetch should not run for archive replay'); },
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.source, 'archive');
    assert.equal(result.archivePriceHits, 1);
    assert.equal(result.fallbackOnlyCount, 0);
    assert.equal(result.trades, 1);
    assert.equal(result.results[0]?.historySource, 'archive');
    assert.equal(result.archiveCoverage?.price_files, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('runPolymarketBacktest uses Gamma outcomePrices fallback when CLOB is empty', async () => {
  const result = await runPolymarketBacktest({
    strategy: 'low_prob_dip', entryThreshold: 0.15,
    _fetchMarkets: async () => ({ ok: true, source: 'fixture', data: [{ id: 'mkt-resolved', question: 'Will EIP-4844 ship by EOY?', endDate: '2024-01-01T00:00:00.000Z', clobTokenIds: '["token-yes","token-no"]', bestAsk: '0', outcomePrices: '["0.08","0.92"]' }] }),
    _fetchHistory: async () => ({ ok: true, source: 'fixture', data: [] }),
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.marketsScanned, 1);
  assert.equal(result.gammaFallbacks, 1);
  assert.equal(result.trades, 1);
  assert.equal(result.wins, 0);
  assert.equal(result.results[0]?.gammaFallback, true);
});

test('runPolymarketBacktest returns error for unknown strategy', async () => {
  const result = await runPolymarketBacktest({
    strategy: 'nonexistent',
    _fetchMarkets: async () => ({ ok: true, source: 'fixture', data: [{ id: 'm1', tokens: [{ outcome: 'Yes', token_id: 'tok1' }], bestAsk: '1' }] }),
    _fetchHistory: async () => ({ ok: true, source: 'fixture', data: [{ t: 1700000000, p: 0.05 }, { t: 1700086400, p: 0.08 }, { t: 1700172800, p: 0.06 }] }),
  });
  assert.equal(result.ok, false);
  if ('error' in result) assert.match(result.error, /Unknown strategy/);
});

test('runPolymarketBacktest records orderbook-lite snapshots when enabled', async () => {
  const root = tempArchive();
  try {
    writePolymarketArchiveChunk({ markets: [{ id: 'mkt-lite', question: 'Will the snapshot be captured?', endDate: '2026-02-01T00:00:00.000Z', tokens: [{ outcome: 'Yes', token_id: 'tok-lite' }], bestAsk: '1' }], tokenId: 'tok-lite', prices: [{ t: 1700000000, p: 0.08 }, { t: 1700086400, p: 0.29 }] }, { root });
    const result = await runPolymarketBacktest({
      archiveRoot: root,
      captureOrderbookLite: true,
      captureThrottleMs: 0,
      _captureOrderbookLite: async (
        market: Record<string, any>,
        tokenId: string,
        options: Record<string, any>,
      ) => ({
        ok: true,
        rows: [{
          market_id: market.market_id || market.id || null,
          condition_id: market.condition_id || market.conditionId || null,
          token_id: tokenId,
          role: options?.role,
          snapshot_ts: Math.floor(Number(options?.since) / 1000),
          snapshot_iso: new Date(Number(options?.since)).toISOString(),
          source: 'pmxt_archive',
          best_bid: 0.4,
          best_ask: 0.44,
          mid: 0.42,
          spread: 0.04,
          depth_1pct: 60,
          depth_5pct: 120,
          last_trade_price: 0.42,
          is_neg_risk: false,
          raw_source: null,
        }],
      }),
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.orderbookLiteCaptured, 2);
    assert.equal(result.orderbookLiteFailures, 0);
    assert.ok(result.results[0]?.orderbookLite);
    assert.equal(result.results[0]?.orderbookLite?.entry?.depth_5pct, 120);
    assert.ok(result.totalExecutionCost > 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('runPolymarketOrderbookLiteBackfill delegates to the capture path', async () => {
  const root = tempArchive();
  try {
    writePolymarketArchiveChunk({ markets: [{ id: 'mkt-backfill', question: 'Will the backfill path work?', endDate: '2026-02-01T00:00:00.000Z', tokens: [{ outcome: 'Yes', token_id: 'tok-backfill' }], bestAsk: '1' }], tokenId: 'tok-backfill', prices: [{ t: 1700000000, p: 0.07 }, { t: 1700086400, p: 0.29 }] }, { root });
    const result = await runPolymarketOrderbookLiteBackfill({
      archiveRoot: root,
      captureThrottleMs: 0,
      _captureOrderbookLite: async (
        market: Record<string, any>,
        tokenId: string,
        options: Record<string, any>,
      ) => ({
        ok: true,
        rows: [{
          market_id: market.market_id || market.id || null,
          condition_id: market.condition_id || market.conditionId || null,
          token_id: tokenId,
          role: options?.role,
          snapshot_ts: Math.floor(Number(options?.since) / 1000),
          snapshot_iso: new Date(Number(options?.since)).toISOString(),
          source: 'pmxt_archive',
          best_bid: 0.39,
          best_ask: 0.43,
          mid: 0.41,
          spread: 0.04,
          depth_1pct: 55,
          depth_5pct: 130,
          last_trade_price: 0.41,
          is_neg_risk: false,
          raw_source: null,
        }],
      }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.mode, 'orderbook_lite_backfill');
    assert.equal(result.downloadedSnapshots, 2);
    assert.equal(result.failedSnapshots, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('runPolymarketOrderbookLiteBackfill captures fallback windows without price history', async () => {
  const root = tempArchive();
  try {
    writePolymarketArchiveChunk({ markets: [{ id: 'mkt-empty', question: 'Will fallback capture still work?', createdAt: '2025-01-01T00:00:00.000Z', endDate: '2025-01-10T00:00:00.000Z', tokens: [{ outcome: 'Yes', token_id: 'tok-empty' }], volume: 5000 }], tokenId: 'tok-empty', prices: [] }, { root });
    const result = await runPolymarketOrderbookLiteBackfill({
      archiveRoot: root,
      captureThrottleMs: 0,
      _captureOrderbookLite: async (
        market: Record<string, any>,
        tokenId: string,
        options: Record<string, any>,
      ) => ({
        ok: true,
        rows: [{
          market_id: market.market_id || market.id || null,
          condition_id: market.condition_id || market.conditionId || null,
          token_id: tokenId,
          role: options?.role,
          snapshot_ts: Math.floor(Number(options?.since) / 1000),
          snapshot_iso: new Date(Number(options?.since)).toISOString(),
          source: 'pmxt_archive',
          best_bid: 0.39,
          best_ask: 0.43,
          mid: 0.41,
          spread: 0.04,
          depth_1pct: 55,
          depth_5pct: 130,
          last_trade_price: 0.41,
          is_neg_risk: false,
          raw_source: null,
        }],
      }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.mode, 'orderbook_lite_backfill');
    assert.equal(result.downloadedSnapshots, 2);
    assert.equal(result.failedSnapshots, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('fallback capture preserves open-close windows and failure counters', async () => {
  const calls: { role: string; since?: number | undefined; until?: number | undefined }[] = [];
  const result = await runPolymarketBacktest({
    captureOrderbookLite: true,
    _fetchMarkets: async () => ({ ok: true, source: 'fixture', data: [{ id: 'mkt-boundary', createdAt: '2025-01-01T00:00:00.000Z', endDate: '2025-01-10T00:00:00.000Z', tokens: [{ outcome: 'Yes', token_id: 'tok-boundary' }], outcomePrices: '["1","0"]' }] }),
    _fetchHistory: async () => ({ ok: true, source: 'fixture', data: [] }),
    _captureOrderbookLite: async (_market: unknown, _tokenId: string, options: Record<string, any>) => {
      calls.push({ role: options?.role ?? '', since: Number(options?.since), until: Number(options?.until) });
      return options?.role === 'close' ? { ok: false, rows: [] } : { ok: true, rows: [{ role: options?.role }, { role: options?.role }] };
    },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.gammaSkipped, 1);
  assert.equal(result.trades, 0);
  assert.equal(result.orderbookLiteCaptured, 2);
  assert.equal(result.orderbookLiteFailures, 1);
  assert.deepEqual(calls.map((call) => call.role), ['open', 'close']);
  assert.equal(calls[0]?.since, Date.parse('2025-01-01T00:00:00.000Z'));
  assert.equal(calls[0]?.until, Date.parse('2025-01-10T00:00:00.000Z'));
  assert.equal(calls[1]?.since, Date.parse('2025-01-03T00:00:00.000Z'));
  assert.equal(calls[1]?.until, Date.parse('2025-01-10T00:00:00.000Z'));
});

test('failed archive repair skips fallback capture and leaves repair counters unchanged', async () => {
  let captureCalls = 0;
  const result = await runPolymarketBacktest({
    repairMissing: true, captureOrderbookLite: true,
    _loadMarkets: () => [{ id: 'mkt-repair-failed', createdAt: '2025-01-01T00:00:00.000Z', endDate: '2025-01-10T00:00:00.000Z', tokens: [{ outcome: 'Yes', token_id: 'tok-repair-failed' }] }],
    _loadPrices: () => [], _summarizeArchive: () => ({ root: null, markets: 0, indexed_tokens: 0, price_files: 0, feature_files: 0, orderbook_files: 0, price_points: 0, feature_rows: 0, orderbook_snapshots: 0, missing_price_files: 0, missing_feature_files: 0, missing_orderbook_files: 0 }),
    _fetchHistory: async () => ({ ok: false, error: 'fixture repair failure' }),
    _captureOrderbookLite: async () => { captureCalls += 1; return { ok: true, rows: [{ role: 'unexpected' }] }; },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.source, 'archive');
  assert.equal(result.repairedMissing, 0);
  assert.equal(result.orderbookLiteCaptured, 0);
  assert.equal(result.orderbookLiteFailures, 0);
  assert.equal(captureCalls, 0);
});

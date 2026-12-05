const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  DEFAULT_HISTORY,
  bucketKeyForTimeframe,
  buildCorrelationMatrix,
  buildMarketDataSummary,
  buildMarketUniverse,
  buildPortfolioSnapshot,
  clamp,
  deriveCompressedHistory,
  finiteNumber,
  hasUsefulCorrelationPayload,
  loadHistoryRecords,
  localBackendFallback,
  localStatsFromEquityCsv,
  maxDrawdownFromEquity,
  normalizeRecord,
  parseEquityCsv,
  parseLimit,
  parseSymbolList,
  pearsonCorrelation,
  readJsonFile,
  resolveHistorySlice,
  sortRecordsByTime,
  stringOrFallback,
} = require('../../../../backend/api/services/cli_executor_market.ts');

test('exports the source helper surface and retains pure parsing/stat behavior', () => {
  assert.equal(typeof DEFAULT_HISTORY, 'string');
  assert.equal(stringOrFallback('  value ', 'fallback'), 'value');
  assert.equal(stringOrFallback(' ', 'fallback'), 'fallback');
  assert.equal(parseLimit('12bars'), 12);
  assert.equal(parseLimit('-1'), 0);
  assert.deepEqual(parseSymbolList(' AAPL, BTC , ,ETH '), ['AAPL', 'BTC', 'ETH']);
  assert.equal(finiteNumber('4.25'), 4.25);
  assert.equal(finiteNumber('bad'), null);
  assert.equal(finiteNumber('bad', 9), 9);
  assert.equal(clamp(12, 0, 10), 10);
  assert.deepEqual(parseEquityCsv('100,110,bad,99'), [100, 110, 99]);
  assert.equal(maxDrawdownFromEquity([100, 120, 90]), 0.25);
  assert.deepEqual(localStatsFromEquityCsv('bad'), {
    ok: false, type: 'backend_stats', engine: 'sovereign_web_api', schema_version: 1, error: 'invalid --equity CSV',
  });
  assert.deepEqual(localStatsFromEquityCsv('100,110,99'), {
    ok: true, type: 'backend_stats', engine: 'sovereign_web_api', schema_version: 1,
    source: 'local_equity_curve', degraded: true, metric_basis: 'unannualized_local_equity_curve',
    unavailable_metrics: ['annualized_return', 'sortino', 'calmar'], observations: 3,
    cumulative_return: -0.01, annualized_return: null, volatility: 0.1, sharpe: 0,
    sortino: null, max_drawdown: 0.1, calmar: null,
  });
  assert.equal(hasUsefulCorrelationPayload({ ok: true, sample_size: 2, values: [[1]] }), true);
  assert.equal(hasUsefulCorrelationPayload({ ok: false, sample_size: 2, values: [[1]] }), false);
});

test('loads real temporary JSON through the allowed-path gate and summarizes selected records', (t: any) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-market-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fixture = path.join(root, 'history.json');
  fs.writeFileSync(fixture, JSON.stringify({ records: [
    { symbol: 'aapl', timeframe: '1d', timestamp: '2026-01-03T00:00:00.000Z', close: 12, volume: 30 },
    { symbol: 'AAPL', timeframe: '1d', timestamp: '2026-01-01T00:00:00.000Z', close: 10, volume: 10 },
    { symbol: 'AAPL', timeframe: '1d', timestamp: '2026-01-02T00:00:00.000Z', close: 11, volume: 20 },
    { symbol: 'AAPL', timeframe: '1w', timestamp: '2026-01-05', close: 99, volume: 0 },
  ] }));
  const records = loadHistoryRecords(fixture);
  assert.equal(records.length, 4);
  assert.deepEqual(resolveHistorySlice(records, 'aapl', '1d', 2).map((record: Record<string, any>) => record.timestamp), [
    '2026-01-02T00:00:00.000Z', '2026-01-03T00:00:00.000Z',
  ]);
  assert.deepEqual(sortRecordsByTime(records).map((record: Record<string, any>) => record.timestamp), [
    '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', '2026-01-03T00:00:00.000Z', '2026-01-05',
  ]);
  assert.deepEqual(readJsonFile(fixture), JSON.parse(fs.readFileSync(fixture, 'utf8')));
  assert.equal(readJsonFile(path.join(root, 'missing.json')), null);

  const summary = buildMarketDataSummary({ input: fixture, symbol: 'aapl', timeframe: '1d', max_bars: '2' });
  assert.deepEqual(summary.summary, {
    symbol: 'AAPL', timeframe: '1d', bars: 2,
    first_timestamp: '2026-01-02T00:00:00.000Z', last_timestamp: '2026-01-03T00:00:00.000Z',
    first_close: 11, last_close: 12, min_close: 11, max_close: 12, total_volume: 50,
  });
  assert.equal(summary.quality.usable_records, 2);
  assert.equal(loadHistoryRecords('/etc/passwd').length, 0);
});

test('normalizes records and compacts daily history to exact weekly and monthly buckets', () => {
  assert.deepEqual(normalizeRecord({ symbol: ' spy ', timeframe: '1d', date: '2026-01-04', close: '4', volume: '5' }), {
    symbol: 'SPY', timeframe: '1d', date: '2026-01-04', timestamp: '2026-01-04', close: 4, volume: 5,
  });
  assert.equal(bucketKeyForTimeframe('2026-01-04T15:00:00Z', '1w'), '2025-12-29');
  assert.equal(bucketKeyForTimeframe('2026-02-04T15:00:00Z', '1mo'), '2026-02');
  assert.equal(bucketKeyForTimeframe('not-a-date', '1w'), 'not-a-date');
  const daily = [
    normalizeRecord({ symbol: 'SPY', timeframe: '1d', timestamp: '2026-01-01', close: 10, volume: 2 }),
    normalizeRecord({ symbol: 'SPY', timeframe: '1d', timestamp: '2026-01-02', close: 11, volume: 3 }),
    normalizeRecord({ symbol: 'SPY', timeframe: '1d', timestamp: '2026-01-05', close: 12, volume: 4 }),
  ];
  const weekly = deriveCompressedHistory(daily, 'spy', '1w', 0);
  assert.deepEqual(weekly.map(({ timestamp, close }: Record<string, any>) => ({ timestamp, close })), [
    { timestamp: '2025-12-29', close: 11 }, { timestamp: '2026-01-05', close: 12 },
  ]);
  assert.equal(deriveCompressedHistory(daily, 'SPY', '1mo', 1)[0]?.timestamp, '2026-01');
});

test('correlation aligns common timestamps and preserves source Pearson calculation', (t: any) => {
  assert.equal(pearsonCorrelation([1, 2, 3], [2, 4, 6]), 1);
  assert.equal(pearsonCorrelation([1, 2, 3], [6, 4, 2]), -1);
  assert.equal(pearsonCorrelation([1, 1], [2, 3]), 0);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-correlation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fixture = path.join(root, 'prices.json');
  fs.writeFileSync(fixture, JSON.stringify({ sources: [
    ...[1, 2, 3].map((close, index) => ({ symbol: 'AAA', timeframe: '1d', timestamp: `2026-01-0${index + 1}`, close })),
    ...[2, 4, 6].map((close, index) => ({ symbol: 'BBB', timeframe: '1d', timestamp: `2026-01-0${index + 1}`, close })),
    { symbol: 'CCC', timeframe: '1d', timestamp: '2026-01-02', close: 9 },
  ] }));
  const matrix = buildCorrelationMatrix({ input: fixture, symbols: 'AAA,BBB', timeframe: '1d' });
  assert.equal(matrix.sample_size, 3);
  assert.deepEqual(matrix.labels, ['AAA', 'BBB']);
  assert.deepEqual(matrix.values, [[1, 1], [1, 1]]);
  assert.equal(matrix.ok, true);
  assert.equal(buildCorrelationMatrix({ input: fixture, symbols: 'AAA,CCC', timeframe: '1d' }).sample_size, 1);
});

test('universe and portfolio fallback project local records without external providers', (t: any) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-universe-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fixture = path.join(root, 'universe.json');
  fs.writeFileSync(fixture, JSON.stringify({ bars: [
    { symbol: 'BBB', timeframe: '1d', timestamp: '2026-01-01', close: 2, volume: 3 },
    { symbol: 'AAA', timeframe: '1d', timestamp: '2026-01-02', close: 1, volume: 2 },
    { symbol: 'BBB', timeframe: '1d', timestamp: '2026-01-03', close: 4, volume: 5 },
  ] }));
  const universe = buildMarketUniverse({ input: fixture, max_entries: 1 });
  assert.deepEqual(universe.entries, [{
    symbol: 'BBB', records: 2, first_timestamp: '2026-01-01', last_timestamp: '2026-01-03',
  }]);
  const portfolio = buildPortfolioSnapshot({ cash: '500', positions: 'aapl:2:10, msft:3:20, :4:50' });
  assert.deepEqual(portfolio.positions, [
    { symbol: 'AAPL', quantity: 2, average_price: 10 },
    { symbol: 'MSFT', quantity: 3, average_price: 20 },
  ]);
  assert.deepEqual(portfolio.summary, { market_value: 80, equity: 580, positions: 2 });
  assert.deepEqual(localBackendFallback('unsupported'), {
    available: false, ok: false, error: 'No local fallback available for unsupported',
  });
  const dataFallback = localBackendFallback('data summary', { input: fixture });
  const universeFallback = localBackendFallback('universe', { input: fixture });
  const correlationFallback = localBackendFallback('correlation', { input: fixture });
  const portfolioFallback = localBackendFallback('portfolio', {});
  assert.equal('type' in dataFallback ? dataFallback.type : null, 'market_data_summary');
  assert.equal('type' in universeFallback ? universeFallback.type : null, 'market_universe');
  assert.equal('type' in correlationFallback ? correlationFallback.type : null, 'correlation_matrix');
  assert.equal('type' in portfolioFallback ? portfolioFallback.type : null, 'portfolio_snapshot');
});

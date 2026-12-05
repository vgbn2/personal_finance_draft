const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { buildScorecard, buildScorecardRefreshArgs, parseScorecardOptions, renderScorecard: routeRenderScorecard, renderShadowCatalog: routeRenderShadowCatalog, summarizeExclusions } = require('../../../../../backend/api/routes/market/scorecard.ts');
const { renderScorecard, renderShadowCatalog } = require('../../../../../frontend/cli/commands/research/scorecard.ts');
const { writeTsIndex } = require('../../../../../backend/data/storage/ts_index_storage.ts');

const NOW = Date.parse('2026-07-11T12:00:00.000Z');
const PERIODS = { '1h': 60 * 60_000, '4h': 4 * 60 * 60_000 };

function bars(symbol: string, timeframe: keyof typeof PERIODS, count: number, closeAt: number) {
  return Array.from({ length: count }, (_, index) => {
    const close = 100 + index;
    return {
      symbol, family: 'crypto', provider: 'scorecard-test', timeframe,
      timestamp: new Date(closeAt - (count - index - 1) * PERIODS[timeframe]).toISOString(),
      open: close - 0.5, high: close + 1, low: close - 1, close, volume: 1000 + index,
    };
  });
}

test('scorecard reads real TS-index storage and excludes incomplete timeframe coverage', async () => {
  const tsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorecard-ts-'));
  try {
    writeTsIndex(tsDir, { sources: [
      ...bars('FRESHUSDT', '1h', 30, NOW - PERIODS['1h']),
      ...bars('FRESHUSDT', '4h', 30, NOW - PERIODS['4h']),
      ...bars('PARTIALUSDT', '1h', 30, NOW - PERIODS['1h']),
    ] });
    const result = await buildScorecard(
      ['--family', 'crypto', '--tf', '1h,4h', '--min-conf', '0'],
      { tsDir, now: NOW, universeLoader: async () => [
        { symbol: 'FRESHUSDT', family: 'crypto', market: null, sector: null, coordinate_id: 'FRESHUSDT' },
        { symbol: 'PARTIALUSDT', family: 'crypto', market: null, sector: null, coordinate_id: 'PARTIALUSDT' },
        { symbol: 'MACRO', family: 'macro', market: null, sector: null, coordinate_id: 'MACRO' },
      ] },
    );
    const scorecard = result as Extract<Awaited<ReturnType<typeof buildScorecard>>, { schema_version: 2 }>;
    assert.equal(scorecard.ok, true);
    assert.equal(scorecard.schema_version, 2);
    assert.equal(scorecard.total_symbols, 2);
    assert.deepEqual(scorecard.rows.map((row: Record<string, any>) => row.symbol), ['FRESHUSDT']);
    assert.equal(scorecard.exclusions[0]?.reasons[0]?.reason, 'insufficient data');
    assert.equal(scorecard.rows[0]?.data_as_of, new Date(NOW - PERIODS['4h']).toISOString());
    const output = renderScorecard(scorecard.rows, scorecard.filters, scorecard.elapsed_ms, scorecard, scorecard.market_context, { width: 80, colorize: false });
    assert.match(output, /1 eligible  ·  0 degraded  ·  1 excluded/);
    assert.ok(output.split('\n').every((line: string) => line.length <= 80));
  } finally {
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('scorecard options, refresh arguments, and exclusion aggregation retain source contracts', () => {
  assert.equal(routeRenderScorecard, renderScorecard);
  assert.equal(routeRenderShadowCatalog, renderShadowCatalog);
  assert.equal(parseScorecardOptions(['--tf', 'invalid']).ok, false);
  assert.deepEqual(buildScorecardRefreshArgs({ family: 'crypto', timeframes: ['1h', '4h', '1d'] }), [
    '--families', 'crypto', '--timeframes', '1h,4h,1d', '--days', '30', '--concurrency', '3',
  ]);
  assert.deepEqual(summarizeExclusions([{ symbol: 'X', family: 'crypto', reasons: [{ reason: 'stale data', timeframe: '1h' }] }]), {
    total: 1, by_reason: { 'stale data': 1 }, by_timeframe: { '1h': { 'stale data': 1 } },
  });
});

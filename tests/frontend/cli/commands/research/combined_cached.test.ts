const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { writeTsIndex } = require('../../../../../backend/data/storage/ts_index_storage.ts');
const { buildCachedCombinedResearch } = require('../../../../../frontend/cli/commands/research/combined.ts');
const { buildCachedCombinedResearch: buildBackendCombinedResearch } = require('../../../../../backend/research/analytics/analysis/services/cached_combined_research.ts');

const DECISION_AT = '2026-07-11T12:00:00.000Z';
const DECISION_MS = Date.parse(DECISION_AT);
const HOUR = 60 * 60_000;

function bars(timeframe: '1h' | '4h', count: number) {
  const interval = timeframe === '1h' ? HOUR : 4 * HOUR;
  return Array.from({ length: count }, (_, index) => {
    const close = 1.1 + index * 0.001;
    return {
      symbol: 'EURUSD',
      family: 'fx',
      provider: 'combined-cached-test',
      timeframe,
      timestamp: new Date(DECISION_MS - (count - index) * interval).toISOString(),
      open: close - 0.0005,
      high: close + 0.001,
      low: close - 0.001,
      close,
      volume: 100,
      coordinate_id: 'fx_pair:OTC:EURUSD',
      config_market: 'OTC',
    };
  });
}

test('cached combined research runs exact-asset inventory through real TS-index scorecard and macro composition', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'combined-cached-'));
  try {
    const tsDir = path.join(dir, 'ts');
    const marketConfigPath = path.join(dir, 'markets.yaml');
    const snapshotPath = path.join(dir, 'snapshot.json');
    const engineConfigPath = path.join(dir, 'combined_assets.json');
    fs.writeFileSync(marketConfigPath, [
      'sources:',
      '  fx:',
      '    enabled: true',
      '    symbols: [EURUSD]',
    ].join('\n'));
    fs.writeFileSync(snapshotPath, JSON.stringify({ sources: [
      { family: 'macro', series: 'CPI', source: 'fred', value: 100, period_end: '2026-05-01T00:00:00.000Z', released_at: '2026-06-01T12:00:00.000Z', available_at: '2026-06-01T12:00:01.000Z', ingested_at: '2026-06-01T12:00:02.000Z', vintage: 'initial' },
      { family: 'macro', series: 'US02YIELD', source: 'fred', value: 4.1, period_end: '2026-07-01T00:00:00.000Z', released_at: '2026-07-02T12:00:00.000Z', available_at: '2026-07-02T12:00:01.000Z', ingested_at: '2026-07-02T12:00:02.000Z', vintage: 'initial' },
    ] }));
    fs.writeFileSync(engineConfigPath, JSON.stringify({
      policy_version: 'exact-asset-v1',
      assets: { 'fx_pair:OTC:EURUSD': { macro_series: ['CPI', 'US02YIELD'], macro_max_age_days: 120 } },
    }));
    writeTsIndex(tsDir, { sources: [...bars('1h', 30), ...bars('4h', 30)] });

    const result = await buildCachedCombinedResearch({
      assetId: 'fx_pair:OTC:EURUSD',
      decisionAt: DECISION_AT,
      timeframes: '1h,4h',
      tsDir,
      snapshotPath,
      marketConfigPath,
      engineConfigPath,
    });

    assert.equal(buildCachedCombinedResearch, buildBackendCombinedResearch);
    const backendResult = await buildBackendCombinedResearch({
      assetId: 'fx_pair:OTC:EURUSD',
      decisionAt: DECISION_AT,
      timeframes: '1h,4h',
      tsDir,
      snapshotPath,
      marketConfigPath,
      engineConfigPath,
    });
    assert.deepEqual(backendResult, result);

    assert.equal(result.ok, true);
    assert.equal(result.asset_id, 'fx_pair:OTC:EURUSD');
    assert.equal(result.decision_at, DECISION_AT);
    assert.equal(result.research_only, true);
    assert.equal(result.decision_ready, false);
    assert.deepEqual(result.components.map((component: Record<string, any>) => component.domain), ['data_quality', 'macro', 'technical']);
    const macro = result.components.find((component: Record<string, any>) => component.domain === 'macro');
    const technical = result.components.find((component: Record<string, any>) => component.domain === 'technical');
    assert.ok(macro);
    assert.ok(technical);
    assert.equal(macro.quality, 'verified');
    assert.equal(technical.quality, 'verified');
    assert.deepEqual((macro.provenance as Array<{ series: string }>).map((item) => item.series), ['CPI', 'US02YIELD']);
    assert.deepEqual((technical.provenance as { evidence_ids: string[] }).evidence_ids, [
      'technical-v2:EURUSD:1h:2026-07-11T11:00:00.000Z',
      'technical-v2:EURUSD:4h:2026-07-11T08:00:00.000Z',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { calculateRollingFeatureFrame } = require('../../../../../backend/research/analytics/indicators/feature_frame.ts');

type SourceFeature = Record<string, unknown> & { rsi: number | null; volatility: number; symbol: string };

/**
 * TEST: INDICATOR DATA FLOW (REAL DATA)
 *
 * Verifies that the feature generator handles real market noise and
 * volatility using a Binance BTCUSDT fixture.
 */
test('feature generator handles real market noise from Binance fixture', () => {
  const fixturePath = path.join(process.cwd(), 'tests/fixtures/real_bars_btc.json');
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as { sources: unknown[] };
  const bars = fixture.sources;

  const periods = { rsi: 14, bollinger: 20 };
  const frame = calculateRollingFeatureFrame(fixture as never, 20, periods);

  assert.ok(frame.features.length > 0, 'Should produce features from real data');
  const latest = frame.features[frame.features.length - 1]! as SourceFeature;

  // Verify real-world volatility produces non-null results
  assert.notEqual(latest.rsi, null, 'RSI should be calculated from real noise');
  assert.ok(latest.volatility > 0, 'Volatility should be positive in real market');
  assert.strictEqual(latest.symbol, 'BTCUSDT');

  console.log(`[VISIBILITY] Tested with ${bars.length} real BTC bars.`);
  console.log(`[VISIBILITY] Latest RSI: ${latest.rsi?.toFixed(2)}`);
});

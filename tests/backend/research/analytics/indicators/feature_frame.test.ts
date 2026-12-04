const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  calculateFeatureFrame,
  calculateRollingFeatureFrame,
  generateSampleBars,
  groupOhlcv,
  mergePeriods,
  rsi,
} = require('../../../../../backend/research/analytics/indicators/feature_frame.ts');

test('feature frames group OHLCV and preserve period overrides, metadata and rolling rows', () => {
  const bars = generateSampleBars('SPY', 40);
  const snapshot = { sources: [...bars, { ...bars[0]!, family: 'macro', symbol: 'CPI' }] };
  assert.equal(groupOhlcv(snapshot).size, 1);
  const frame = calculateRollingFeatureFrame(snapshot, 2, { rsi: 7, atr: 7, bollinger: 10 });
  assert.equal(frame.feature_count, 39);
  assert.equal(frame.indicator_periods.rsi, 7);
  assert.equal(frame.features.at(-1)?.symbol, 'SPY');
  assert.equal(typeof frame.features.at(-1)?.return_fast, 'number');
  assert.equal(typeof rsi(generateSampleBars('SPY', 20).map((bar: Record<string, any>) => bar.close), 14), 'number');
  const full = calculateFeatureFrame(bars);
  assert.equal(full.feature_count, 1);
  assert.equal(full.features[0]?.bars, 40);
  assert.equal(mergePeriods({ rsi: 7 }).rsi, 7);
});

test('feature-frame output retains expected scalar indicator fields', () => {
  const manifestPath = path.join(process.cwd(), 'configs/system/indicator_manifest.yaml');
  const frame = calculateRollingFeatureFrame(generateSampleBars('SPY', 30), 20, { rsi: 14, bollinger: 20 });
  assert.ok(frame.features.length > 0);
  const latest = frame.features.at(-1)!;
  for (const key of ['key', 'symbol', 'family', 'provider', 'timeframe', 'as_of', 'bars', 'close', 'rsi', 'atr', 'bollinger_upper']) {
    assert.ok(Object.hasOwn(latest, key), `missing source feature field ${key}`);
  }
  assert.equal(fs.existsSync(manifestPath), false, 'fixture establishes the checked-in target uses fallback mode');
});

test('feature frame rejects invalid group input and records insufficient history', () => {
  assert.throws(() => groupOhlcv(null as never), TypeError);
  const frame = calculateFeatureFrame(generateSampleBars('SPY', 1));
  assert.equal(frame.feature_count, 0);
  assert.deepEqual(frame.skipped.map((item: Record<string, any>) => [item.reason, item.bars]), [['insufficient_history', 1]]);
});

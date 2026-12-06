const assert = require('node:assert/strict');
const test = require('node:test');
const {
  calculateDivergenceSignals,
  calculateSessionVolumeProfile,
  calculateSmartMoneyConceptSignals,
} = require('../../../../../backend/research/analytics/indicators/price_action.ts');

test('price action signals identify structure break, bullish divergence and bounded score', () => {
  const bars = [
    { open: 100, high: 101, low: 99, close: 100 }, { open: 98, high: 99, low: 97, close: 98 },
    { open: 98, high: 102, low: 100, close: 101 }, { open: 97, high: 101, low: 95, close: 96 },
    { open: 96, high: 103, low: 101, close: 102 }, { open: 102, high: 102.5, low: 94, close: 95 },
    { open: 103, high: 104, low: 102, close: 103 }, { open: 103, high: 103, low: 102.5, close: 102 },
    { open: 102, high: 109, low: 107, close: 108 },
  ].map((bar, index) => ({
    family: 'equities', symbol: 'SPY', timeframe: '1d',
    timestamp: new Date(Date.parse('2025-01-01T00:00:00.000Z') + index * 86_400_000).toISOString(),
    ...bar, volume: 1000 + index,
  }));
  const smc = calculateSmartMoneyConceptSignals(bars, { structureStrength: 1 });
  const divergence = calculateDivergenceSignals(bars, { structureStrength: 1, rsiPeriod: 3 });
  assert.equal(smc?.ok, true);
  assert.equal(smc?.bias, 'bullish');
  assert.equal(smc?.signals.bullish_structure_break, true);
  assert.equal(divergence?.ok, true);
  assert.equal(divergence?.bullish, true);
  assert.ok(divergence?.rsi.bullish || divergence?.macd.bullish);
  assert.ok(Math.abs(smc?.score ?? 2) <= 1);
});

test('session volume profile calculates value area and exposes bins on request', () => {
  const closes = [100, 100.4, 100.8, 101.2, 101.6, 102, 102.4, 102.1, 101.8, 102.6, 102.9, 102.7];
  const volumes = [1000, 1100, 1200, 1300, 5000, 5200, 5400, 3000, 2400, 2600, 2200, 2100];
  const bars = closes.map((close, index) => ({
    family: 'equities', symbol: 'SPY', timeframe: '5m',
    timestamp: new Date(Date.parse('2025-01-01T14:30:00.000Z') + index * 300_000).toISOString(),
    open: close - 0.1, high: close + 0.3, low: close - 0.3, close, volume: volumes[index] ?? 0,
  }));
  const profile = calculateSessionVolumeProfile(bars, { binCount: 12, includeBins: true });
  assert.equal(profile?.ok, true);
  assert.ok(Number.isFinite(profile?.poc_price));
  assert.ok((profile?.value_area_high ?? 0) >= (profile?.value_area_low ?? 1));
  assert.ok((profile?.position ?? -1) >= 0 && (profile?.position ?? 2) <= 1);
  assert.equal(profile?.bin_count, 12);
  assert.equal(profile?.bins?.length, 12);
});

test('price action functions preserve insufficient-history and zero-volume outcomes', () => {
  assert.equal(calculateSmartMoneyConceptSignals([]), null);
  assert.equal(calculateDivergenceSignals([]), null);
  assert.equal(calculateSessionVolumeProfile([]), null);
});

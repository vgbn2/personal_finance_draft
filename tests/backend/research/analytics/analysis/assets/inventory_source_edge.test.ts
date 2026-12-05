const assert = require('node:assert/strict');
const test = require('node:test');
const { inventoryMarketConfig } = require('../../../../../../backend/research/analytics/analysis/assets/index.ts');

test('truthy malformed single evidence dimensions retain source TypeError behavior', () => {
  assert.throws(() => inventoryMarketConfig({ macro: { series: 'CPI' } }), TypeError);
});

test('truthy malformed cross evidence dimensions retain source TypeError behavior', () => {
  assert.throws(() => inventoryMarketConfig({ weather: { locations: 'NYC', metrics: ['temperature'] } }), TypeError);
});

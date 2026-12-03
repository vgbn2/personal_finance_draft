import assert from 'node:assert/strict';
import test from 'node:test';
import { inventoryMarketConfig } from '../../../../../../backend/research/analytics/analysis/assets/index.ts';

test('truthy malformed single evidence dimensions retain source TypeError behavior', () => {
  assert.throws(() => inventoryMarketConfig({ macro: { series: 'CPI' } }), TypeError);
});

test('truthy malformed cross evidence dimensions retain source TypeError behavior', () => {
  assert.throws(() => inventoryMarketConfig({ weather: { locations: 'NYC', metrics: ['temperature'] } }), TypeError);
});

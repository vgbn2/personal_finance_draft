const assert = require('node:assert/strict');
const test = require('node:test');
const { validateScorecardRow } = require('../../../../../shared/contracts/analysis/index.ts');
const fixtures = require('../../../../fixtures/analysis/synthetic_fixtures.ts');

test('falsy malformed factors retain distinct domain set entries', () => {
  const result = validateScorecardRow({
    ...fixtures.equityScorecardRow,
    factor_results: [0, false, null, ''],
  });

  // Source oracle: domains.add(factor && factor.domain) stores 0/false/null/'' separately.
  assert.deepEqual(result.errors.map(({ code }: Record<string, any>) => code), [
    'invalid_type',
    'invalid_type',
    'invalid_type',
    'invalid_type',
    'missing_data_quality',
  ]);
});

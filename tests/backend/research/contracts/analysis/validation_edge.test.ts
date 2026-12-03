import assert from 'node:assert/strict';
import test from 'node:test';
import { validateScorecardRow } from '../../../../../backend/research/contracts/analysis/index.ts';
import * as fixtures from '../../../../fixtures/analysis/synthetic_fixtures.ts';

test('falsy malformed factors retain distinct domain set entries', () => {
  const result = validateScorecardRow({
    ...fixtures.equityScorecardRow,
    factor_results: [0, false, null, ''],
  });

  // Source oracle: domains.add(factor && factor.domain) stores 0/false/null/'' separately.
  assert.deepEqual(result.errors.map(({ code }) => code), [
    'invalid_type',
    'invalid_type',
    'invalid_type',
    'invalid_type',
    'missing_data_quality',
  ]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { backendPortfolio } from '../../../../backend/api/services/cli_executor.ts';
import { CLI_CANDIDATES } from '../../../../backend/services/runtime/paths.ts';

test('portfolio fallback cache preserves each requested fixture', (t) => {
  const candidates = CLI_CANDIDATES.splice(0);
  t.after(() => CLI_CANDIDATES.push(...candidates));
  const first = backendPortfolio({ cash: '500', positions: 'AAA:2:10' });
  const second = backendPortfolio({ cash: '700', positions: 'BBB:3:20' });

  assert.equal(first.source, 'local_fixture');
  assert.equal(first.cash, 500);
  assert.equal(second.source, 'local_fixture');
  assert.equal(second.cash, 700);
  assert.deepEqual(second.positions, [{ symbol: 'BBB', quantity: 3, average_price: 20 }]);
});

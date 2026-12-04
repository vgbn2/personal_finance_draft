import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('paper-only CLI callers load execution adapters without dist/ and execute without credentials or orders', async () => {
  const { commandBackend } = require(path.join(REPO_ROOT, 'frontend/cli/commands/tools/backend.ts'));
  const polyExit = await commandBackend(['polymarket-bundle', '--dry-run', '--json']);
  assert.equal(polyExit, 0);

  const { runOptionsBotCycle } = require(path.join(REPO_ROOT, 'frontend/cli/commands/strategies/options_bot_runner.ts'));
  const optRes = await runOptionsBotCycle({ dryRun: true, currency: 'BTC' });
  assert.equal(optRes.ok, true);
  assert.equal(optRes.dryRun, true);
  assert.equal(optRes.executionResult, null);
  assert.equal(optRes.currency, 'BTC');
  assert.equal(optRes.riskDecision.approved, true);
});

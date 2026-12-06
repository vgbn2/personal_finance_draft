import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const main = fileURLToPath(new URL('../../../../../frontend/cli/main.ts', import.meta.url));

test('source CLI fixture name and combined rejection exit contract survive dispatch', () => {
  for (const args of [
    ['scorecard', '--schema', '3', '--fixture', 'all-recorded'],
    ['combined', '--asset-id', 'EURUSD'],
    ['combined', '--asset-id', 'fx_pair:OTC:NOT_CONFIGURED'],
  ]) {
    const result = spawnSync(process.execPath, [
      '--permission', `--allow-fs-read=${root}`,
      '--import', 'data:text/javascript,globalThis.fetch=async()=>{throw new Error("unexpected provider call")};',
      main, ...args, '--json',
    ], {
      cwd: root, env: { SOVEREIGN_SKIP_DOTENV: '1' }, encoding: 'utf8', timeout: 15_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    const payload = JSON.parse(result.stdout) as Record<string, unknown>;
    assert.equal(payload.decision_ready, false);
    assert.equal(payload.research_only, true);
    if (args[0] === 'scorecard') {
      assert.equal(payload.ok, true);
      assert.equal(payload.schema_version, 3);
      assert.deepEqual(payload.counts, {
        rows: 7, eligible: 0, degraded: 4, excluded: 3, recorded_provider_envelopes: 7,
      });
    } else {
      assert.deepEqual(payload.reasons, args[2] === 'EURUSD'
        ? ['valid exact asset_id and decision_at are required'] : ['unknown_exact_asset']);
    }
  }
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const main = fileURLToPath(new URL('../../../../../frontend/cli/main.ts', import.meta.url));
const networkGuard = 'data:text/javascript,globalThis.fetch=async()=>{throw new Error("unexpected provider call")};';

function run(args: string[], status = 0): Record<string, unknown> {
  const result = spawnSync(process.execPath, [
    '--permission', `--allow-fs-read=${root}`, '--import', networkGuard,
    main, ...args, '--json',
  ], {
    cwd: root,
    env: { SOVEREIGN_SKIP_DOTENV: '1' },
    encoding: 'utf8',
    timeout: 15_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, status, result.stderr);
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

test('scorecard CLI reaches the real recorded catalog without writes or provider calls', () => {
  const payload = run(['scorecard', '--schema', '3', '--fixture', 'all-recorded']);
  assert.equal(payload.ok, true);
  assert.equal(payload.schema_version, 3);
  assert.equal(payload.research_only, true);
  assert.equal(payload.decision_ready, false);
  assert.deepEqual(payload.counts, {
    rows: 7, eligible: 0, degraded: 4, excluded: 3, recorded_provider_envelopes: 7,
  });
});

test('combined CLI uses exact-asset validation and rejects unknown assets offline', () => {
  const bare = run(['combined', '--asset-id', 'EURUSD'], 0);
  assert.equal(bare.ok, false);
  assert.deepEqual(bare.reasons, ['valid exact asset_id and decision_at are required']);
  const unknown = run(['combined', '--asset-id', 'fx_pair:OTC:NOT_CONFIGURED'], 0);
  assert.equal(unknown.ok, false);
  assert.deepEqual(unknown.reasons, ['unknown_exact_asset']);
  assert.equal(unknown.decision_ready, false);
  assert.equal(unknown.research_only, true);
});

test('mass-backfill CLI reaches the real read-only execution planner', () => {
  const payload = run(['mass-backfill', '--dry-run', '--timeframes', '1d', '--force']);
  assert.equal(payload.ok, true);
  assert.equal(payload.dry_run, true);
  assert.equal(payload.force, true);
  assert.deepEqual(payload.timeframes, ['1d']);
  assert.equal(payload.days, '7300');
  assert.equal(payload.concurrency, 10);
  assert.ok(Number(payload.symbols) > 0);
  assert.equal(payload.pending_jobs, payload.symbols);
  assert.equal(payload.total_jobs, payload.symbols);
  assert.equal(payload.skipped_jobs, 0);
});

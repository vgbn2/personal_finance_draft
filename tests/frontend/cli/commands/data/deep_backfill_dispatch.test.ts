import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const main = fileURLToPath(new URL('../../../../../frontend/cli/main.ts', import.meta.url));

// Permission isolation denies disk writes and subprocesses inside the real CLI.
test('deep-backfill dispatcher produces read-only plans and rejects invalid requests', () => {
  for (const [args, expectedStatus, expected] of [
    [['crypto-deep-backfill', '--symbol', 'BTCUSDT', '--days', '30'], 0, { dry_run: true, symbol_list: ['BTCUSDT'], timeframe: '1m', days: 30 }],
    [['data', 'equity-deep-backfill', '--symbol', 'AAPL', '--days', '30'], 0, { dry_run: true, symbol_list: ['AAPL'], timeframe: '1m', days: 30 }],
    [['data', 'crypto-deep-backfill', '--symbol', 'BTCUSDT', '--days', '5'], 1, { ok: false }],
    [['crypto-deep-backfill', '--symbol', 'NOT_CONFIGURED'], 1, { ok: false }],
  ] as const) {
    const result = spawnSync(process.execPath, [
      '--permission', `--allow-fs-read=${root}`, main, ...args, '--dry-run', '--json',
    ], {
      cwd: root,
      env: { ...process.env, SOVEREIGN_SKIP_DOTENV: '1' },
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, expectedStatus, result.stderr);
    assert.equal(result.stderr, '');
    const payload = JSON.parse(result.stdout) as Record<string, unknown>;
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(payload[key], value);
  }
});

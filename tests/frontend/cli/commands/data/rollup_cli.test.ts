import assert from 'node:assert/strict';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { readTsIndex, writeTsIndex } = require('../../../../../backend/data/storage/ts_index_storage.ts');

const cli = fileURLToPath(new URL('../../../../../frontend/cli/main.ts', import.meta.url));

test('CLI rollup discovers actual SOVT bins, derives hourly OHLCV and preserves the base bytes', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'finance-rollup-cli-'));
  try {
    const base = Date.UTC(2026, 5, 12, 14);
    writeTsIndex(root, {
      sources: Array.from({ length: 24 }, (_, index) => ({
        family: 'crypto',
        provider: 'binance',
        symbol: 'TST',
        timeframe: '5m',
        timestamp: new Date(base + index * 300_000).toISOString(),
        open: 100 + index,
        high: 101 + index,
        low: 99 + index,
        close: 100 + index,
        volume: 2,
      })),
    });
    const baseBin = readFileSync(path.join(root, 'TST_5m.bin'));
    for (const alias of [['intraday-rollup'], ['data', 'intraday-rollup']]) {
      const result = spawnSync(process.execPath, [cli, ...alias, '--ts-dir', root, '--timeframes', '1h', '--family', 'crypto', '--dry-run', '--json'], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      const plan: { dry_run: boolean; symbol_list: string[] } = JSON.parse(result.stdout);
      assert.equal(plan.dry_run, true);
      assert.deepEqual(plan.symbol_list, ['TST']);
      assert.equal(readTsIndex(root, 'TST', '1h'), null);
    }
    const result = spawnSync(process.execPath, [cli, 'data', 'intraday-rollup', '--ts-dir', root, '--timeframes', '1h', '--json'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /"successful": 1/);
    assert.ok(result.stdout.includes(`"output": ${JSON.stringify(root)}`));
    const hourly = readTsIndex(root, 'TST', '1h');
    assert.equal(hourly?.length, 2);
    assert.equal(hourly![0]!.open, 100);
    assert.equal(hourly![0]!.close, 111);
    assert.equal(hourly![0]!.volume, 24);
    assert.deepEqual(readFileSync(path.join(root, 'TST_5m.bin')), baseBin);
    const rejected = spawnSync(process.execPath, [cli, 'data', 'intraday-rollup', '--ts-dir', root, '--timeframes', '5m', '--json'], { encoding: 'utf8' });
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.equal((JSON.parse(rejected.stdout) as { ok: boolean }).ok, false);
    console.log('real CLI: 24 stored 5m bars -> two hourly bars; two dry-run aliases; base bytes unchanged; invalid target exit=1');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

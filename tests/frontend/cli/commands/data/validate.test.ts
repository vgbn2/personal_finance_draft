import assert from 'node:assert/strict';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../../../../frontend/cli/main.ts', import.meta.url));

test('snapshot file -> CLI validation -> persisted quality report preserves JSON/human and exit contracts', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'finance-cli-validate-'));
  const input = path.join(root, 'snapshot.json');
  const output = path.join(root, 'quality.json');
  try {
    const snapshot = {
      mode: 'backfill',
      sources: [{
        family: 'crypto', provider: 'binance', symbol: 'BTCUSDT', timeframe: '1d',
        timestamp: '2025-01-01T00:00:00.000Z', open: 100, high: 110, low: 90, close: 105, volume: 10,
      }],
      errors: [],
    };
    writeFileSync(input, JSON.stringify(snapshot));
    for (const alias of [['validate'], ['check'], ['data', 'validate']]) {
      const result = spawnSync(process.execPath, [cli, ...alias, '--input', input, '--output', output, '--json'], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      const payload = JSON.parse(result.stdout);
      const report = JSON.parse(readFileSync(output, 'utf8'));
      assert.equal(payload.ok, true);
      assert.equal(payload.total_records, 1);
      assert.equal(payload.usable_records, 1);
      assert.equal(payload.rejected_records, 0);
      assert.equal(payload.errors, report.counts.error);
      assert.equal(payload.output, output);
      assert.equal(report.ok, true);
    }
    const human = spawnSync(process.execPath, [cli, 'validate', '--input', input, '--output', output], { encoding: 'utf8' });
    assert.equal(human.status, 0, human.stderr);
    assert.match(human.stdout, /DATA QUALITY CHECK/);
    assert.match(human.stdout, /Status:  PASS/);
    assert.match(human.stdout, /1 usable \| 0 rejected \| 1 total/);
    snapshot.sources[0]!.close = -1;
    writeFileSync(input, JSON.stringify(snapshot));
    const rejected = spawnSync(process.execPath, [cli, 'validate', '--input', input, '--output', output, '--json'], { encoding: 'utf8' });
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.equal(JSON.parse(rejected.stdout).ok, false);
    assert.equal(JSON.parse(rejected.stdout).rejected_records, 1);
    assert.equal(JSON.parse(readFileSync(output, 'utf8')).ok, false);
    const missing = spawnSync(process.execPath, [cli, 'check', '--input', path.join(root, 'absent.json'), '--output', output, '--json'], { encoding: 'utf8' });
    assert.equal(missing.status, 1, missing.stderr);
    assert.equal(JSON.parse(missing.stdout).errors, 1);
    console.log('snapshot file -> real CLI -> validator -> quality JSON; aliases=3; invalid/missing exit=1');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

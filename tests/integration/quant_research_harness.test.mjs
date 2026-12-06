import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { parseArgs, runHarness } = require('../../backend/scripts/ops/quant_research_harness.ts');

test('quant_research_harness evaluates one cycle and appends one verified JSONL record', async (t) => {
  const dir = mkdtempSync('/dev/shm/sovereign-quant-harness-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledgerPath = join(dir, 'RESEARCH_LEDGER.jsonl');

  const records = await runHarness(['--once', '--ledger', ledgerPath]);
  assert.equal(records.length, 1);
  assert.ok(['PASS', 'REJECT'].includes(records[0].status));
  assert.equal(typeof records[0].checksum, 'string');

  const lines = readFileSync(ledgerPath, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.deepEqual(JSON.parse(lines[0]), records[0]);
});

test('quant_research_harness parses --asset-class/--category/--all-markets/--engine/--no-ai/--help', () => {
  const assetClassOpts = parseArgs(['--asset-class', 'crypto', '--family', 'momentum', '--engine', 'cpp_frame', '--no-ai']);
  assert.equal(assetClassOpts.universe, 'crypto');
  assert.equal(assetClassOpts.family, 'momentum');
  assert.equal(assetClassOpts.engine, 'cpp_frame');
  assert.equal(assetClassOpts.noAi, true);

  const categoryOpts = parseArgs(['--category', 'equities', '--all-markets', '--help']);
  assert.equal(categoryOpts.universe, 'equities');
  assert.equal(categoryOpts.allMarkets, true);
  assert.equal(categoryOpts.help, true);
});

test('quant_research_harness --help exits 0 and dry-run --universe resolves symbols', async (t) => {
  const helpOut = execFileSync(process.execPath, ['backend/scripts/ops/quant_research_harness.ts', '--help'], {
    encoding: 'utf8',
  });
  assert.match(helpOut, /Usage:/);

  const dir = mkdtempSync('/dev/shm/sovereign-quant-dry-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledgerPath = join(dir, 'LEDGER.jsonl');

  const records = await runHarness([
    '--once',
    '--dry-run',
    '--no-ai',
    '--quiet',
    '--universe',
    'ETHUSDT',
    '--family',
    'momentum',
    '--engine',
    'cpp_frame',
    '--ledger',
    ledgerPath,
  ]);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].universe, ['ETHUSDT']);
  assert.equal(records[0].family, 'momentum');
  assert.equal(existsSync(ledgerPath), false);
});

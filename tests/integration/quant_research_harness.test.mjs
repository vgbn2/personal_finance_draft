import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { runHarness } = require('../../backend/scripts/ops/quant_research_harness.ts');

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

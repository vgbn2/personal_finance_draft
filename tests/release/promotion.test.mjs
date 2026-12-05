import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const promote = new URL('../../backend/scripts/ops/promote_release.sh', import.meta.url).pathname;
const commit = '1'.repeat(40);
const run = '1234.1';
const stage = { schema: 1, commit, run, target: 'CT100', profile: 'mock', native: true, api: true, dashboard: true, mockOrder: true, liveDisabled: true, stateExternal: true };

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'release-gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = join(dir, 'candidate.tar.gz');
  const adapter = join(dir, 'host-adapter');
  const called = join(dir, 'adapter-called');
  const receipt = join(dir, 'receipt.json');
  const stageReceipt = join(dir, 'stage.json');
  const payload = Buffer.from('release-gate archive-byte fixture\0');
  writeFileSync(archive, payload);
  const digest = createHash('sha256').update(payload).digest('hex');
  const same = (...args) => [archive, commit, digest, run, ...args];
  const invoke = (phase, ...args) => spawnSync(promote, [phase, ...same(adapter, receipt, ...args)], { encoding: 'utf8' });
  const stub = (body, code = 0) => writeFileSync(adapter, `#!/bin/sh\nprintf 'called' > '${called}'\nprintf '%s\\n' '${JSON.stringify(body)}'\nexit ${code}\n`, { mode: 0o700 });
  return { archive, called, digest, invoke, receipt, stageReceipt, stub };
}

test('stage publishes evidence for the given archive and production rechecks it', (t) => {
  const f = setup(t);
  const stageEvidence = { ...stage, digest: f.digest };
  f.stub(stageEvidence);
  const staged = f.invoke('stage');
  assert.equal(staged.status, 0, staged.stderr);
  assert.deepEqual(JSON.parse(readFileSync(f.receipt, 'utf8')), stageEvidence);
  writeFileSync(f.stageReceipt, readFileSync(f.receipt));
  rmSync(f.receipt);
  const production = { schema: 1, commit, run, digest: f.digest, target: 'CT114', native: true, api: true, dashboard: true, liveDisabled: true, stateExternal: true, independentlyApproved: true };
  f.stub(production);
  const promoted = f.invoke('production', f.stageReceipt);
  assert.equal(promoted.status, 0, promoted.stderr);
  assert.deepEqual(JSON.parse(readFileSync(f.receipt, 'utf8')), production);
});

test('a failed CT100 health probe supplies no receipt and cannot invoke production', (t) => {
  const f = setup(t);
  f.stub({ ...stage, digest: f.digest, api: false });
  assert.equal(f.invoke('stage').status, 1);
  assert.equal(existsSync(f.receipt), false);
  rmSync(f.called);
  assert.equal(f.invoke('production', f.receipt).status, 1);
  assert.equal(existsSync(f.called), false);
});

test('a missing controller, changed run, or tampered archive cannot invoke production', (t) => {
  const f = setup(t);
  assert.equal(f.invoke('stage').status, 1);
  f.stub({});
  writeFileSync(f.stageReceipt, JSON.stringify({ ...stage, digest: f.digest, run: '1234.0' }));
  assert.equal(f.invoke('production', f.stageReceipt).status, 1);
  writeFileSync(f.stageReceipt, JSON.stringify({ ...stage, digest: f.digest }));
  writeFileSync(f.archive, 'modified!');
  assert.equal(f.invoke('production', f.stageReceipt).status, 1);
  assert.equal(existsSync(f.called), false);
});

test('a failed adapter exit cannot publish even a structurally valid receipt', (t) => {
  const f = setup(t);
  f.stub({ ...stage, digest: f.digest }, 2);
  assert.equal(f.invoke('stage').status, 2);
  assert.equal(existsSync(f.receipt), false);
});

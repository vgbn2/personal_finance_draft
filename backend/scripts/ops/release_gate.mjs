import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';

const [phase, archive, commit, digest, run, receiptPath] = process.argv.slice(2);
const checks = {
  stage: { target: 'CT100', profile: 'mock', native: true, api: true, dashboard: true, mockOrder: true, liveDisabled: true, stateExternal: true },
  production: { target: 'CT114', native: true, api: true, dashboard: true, liveDisabled: true, stateExternal: true, independentlyApproved: true },
};

try {
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.match(run, /^\d+\.\d+$/);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  assert.equal(hash.digest('hex'), digest, 'archive digest mismatch');
  if (phase !== 'artifact') {
    assert.ok(Object.hasOwn(checks, phase), 'invalid release phase');
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    assert.deepEqual(receipt, { schema: 1, commit, digest, run, ...checks[phase] }, 'release receipt does not match the required identity and checks');
  }
  console.log(`${phase}: commit=${commit} sha256=${digest} run=${run}`);
} catch {
  console.error(`${phase}: artifact identity or required receipt checks failed`);
  process.exitCode = 1;
}

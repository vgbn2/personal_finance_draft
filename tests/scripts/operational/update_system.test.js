'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '../../..');
const {
  parseUpdateArgs,
  detectUpdateMode,
  resolveGhcrImageRef,
  compareSemverTags,
  runCheck,
} = require('../../../tools/operational/update_system');

test('parseUpdateArgs parses package-manager flags and rejects invalid modes', () => {
  const parsed = parseUpdateArgs([
    '--check',
    '--json',
    '--mode=ct',
    '--version',
    'v1.8.21',
    '--with-tools',
    '--from-source',
  ]);
  assert.equal(parsed.check, true);
  assert.equal(parsed.json, true);
  assert.equal(parsed.mode, 'ct');
  assert.equal(parsed.version, 'v1.8.21');
  assert.equal(parsed.withTools, true);
  assert.equal(parsed.fromSource, true);
  assert.throws(() => parseUpdateArgs(['--mode=invalid']), /Unsupported update mode/);
});

test('detectUpdateMode chooses ct for central-host or cmake-less compose hosts', () => {
  assert.equal(detectUpdateMode({ mode: 'ct' }, { hasCmake: true, hasCompose: false }), 'ct');
  assert.equal(detectUpdateMode({ mode: 'auto' }, { env: { SOVEREIGN_DEPLOYMENT_PROFILE: 'central-host' } }), 'ct');
  assert.equal(detectUpdateMode({ mode: 'auto' }, { env: {}, hasCmake: false, hasCompose: true }), 'ct');
  assert.equal(detectUpdateMode({ mode: 'auto' }, { env: {}, hasCmake: true, hasCompose: true }), 'dev');
});

test('resolveGhcrImageRef and compareSemverTags handle semver tags cleanly', () => {
  assert.equal(
    resolveGhcrImageRef('v1.8.21', 'vgbn2/personal_finance_draft'),
    'ghcr.io/vgbn2/personal_finance_draft:v1.8.21',
  );
  assert.equal(compareSemverTags('v1.8.21', 'v1.8.20') > 0, true);
  assert.equal(compareSemverTags('v1.8.21', 'v1.8.21'), 0);
  assert.equal(compareSemverTags('v1.8.19', 'v1.8.21') < 0, true);
});

test('sv --version and sv update --check --json run without node_modules and exclude codex', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-update-bare-'));
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test Runner',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test Runner',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  try {
    fs.copyFileSync(path.join(REPO_ROOT, 'sv'), path.join(tmpDir, 'sv'));
    fs.chmodSync(path.join(tmpDir, 'sv'), 0o755);
    fs.mkdirSync(path.join(tmpDir, 'tools', 'operational'), { recursive: true });
    fs.copyFileSync(
      path.join(REPO_ROOT, 'tools', 'operational', 'update_system.js'),
      path.join(tmpDir, 'tools', 'operational', 'update_system.js'),
    );
    fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'sovereign-trades', version: '1.8.20' }));

    execFileSync('git', ['init'], { cwd: tmpDir, env: gitEnv });
    execFileSync('git', ['add', '.'], { cwd: tmpDir, env: gitEnv });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: tmpDir, env: gitEnv });
    execFileSync('git', ['tag', 'v1.8.21'], { cwd: tmpDir, env: gitEnv });

    const verRes = spawnSync(path.join(tmpDir, 'sv'), ['--version'], { cwd: tmpDir, encoding: 'utf8' });
    assert.equal(verRes.status, 0, verRes.stderr);
    assert.equal(verRes.stdout.trim(), 'v1.8.20');

    const checkRes = spawnSync(path.join(tmpDir, 'sv'), ['update', '--check', '--json'], { cwd: tmpDir, encoding: 'utf8' });
    assert.equal(checkRes.status, 0, checkRes.stderr);
    const payload = JSON.parse(checkRes.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.currentVersion, 'v1.8.20');
    assert.equal(payload.latestTag, 'v1.8.21');
    assert.equal(payload.updateAvailable, true);
    assert.equal(payload.ghcrImage, 'ghcr.io/vgbn2/personal_finance_draft:v1.8.21');
    assert.equal(payload.tools.codexExcluded, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runCheck respects --version pin cleanly', () => {
  const check = runCheck({ check: true, mode: 'ct', version: 'v1.8.21', repoSlug: 'vgbn2/personal_finance_draft' }, REPO_ROOT);
  assert.equal(check.mode, 'ct');
  assert.equal(check.targetTag, 'v1.8.21');
  assert.equal(check.ghcrImage, 'ghcr.io/vgbn2/personal_finance_draft:v1.8.21');
  assert.equal(check.tools.codexExcluded, true);
});

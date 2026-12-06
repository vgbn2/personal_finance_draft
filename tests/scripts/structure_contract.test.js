const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function exists(relativePath) {
  return fs.existsSync(path.join(REPO_ROOT, relativePath));
}

function git(args) {
  return spawnSync('git', args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true,
  });
}

test('active domain-layout entrypoints exist', () => {
  [
    'backend/cpp_core/CMakeLists.txt',
    'backend/api/app.ts',
    'frontend/cli/main.ts',
    'frontend/cli/sovereign_cli.ts',
    'backend/scripts/data_ops/ingest_market_data.ts',
    'backend/data',
    'backend/research',
    'backend/services',
    'backend/execution',
    'backend/mcp',
    'frontend/dashboard/package.json',
    'storage/data',
    'README.md',
  ].forEach((relativePath) => {
    assert.equal(exists(relativePath), true, `${relativePath} should exist`);
  });
});

test('generated and local-only paths are ignored', () => {
  const ignoredPaths = [
    'node_modules',
    'backend/api/node_modules',
    'backend/execution/node_modules',
    'frontend/dashboard/node_modules',
    'frontend/dashboard/dist',
    'storage/data/cache',
    'storage/data/ts',
    '.mcp.json',
  ];

  ignoredPaths.forEach((relativePath) => {
    const result = git(['check-ignore', '--no-index', relativePath]);
    assert.equal(result.status, 0, `${relativePath} should be ignored`);
  });
});

test('shared/lib remains eliminated in favor of 1-to-1 domain directories', () => {
  assert.equal(exists('shared/lib'), false, 'shared/lib should not exist');
});

test('generated and local-only paths are not tracked', () => {
  const result = git([
    'ls-files',
    'node_modules',
    'backend/api/node_modules',
    'backend/execution/node_modules',
    'frontend/dashboard/node_modules',
    'frontend/dashboard/dist',
    'storage/data/cache',
    'storage/data/ts',
    '.mcp.json',
  ]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '', 'generated/local-only paths should not be tracked');
});

test('local skills, agent configs, and workspace paths are not tracked', () => {
  const result = git([
    'ls-files',
    'skills',
    '.skills',
    '.agents',
    '.agent',
    '.claude',
    '.gemini',
    'skills-lock.json',
    'skill-lock.json',
    'AGENTS.md',
    'CLAUDE.md',
    'GEMINI.md',
    'workspace',
  ]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '', 'local skills, agent configs, and workspace paths should not be tracked');
});

// What: Repository contract guards for strategy YAMLs and canonical docs/ hygiene.
// Does: Verifies host-owned strategy YAMLs are gitignored (leaving only template/CI fixtures) and rejects stray or design markdown files in docs/.
// Why: Prevents personal/automated strategy files from polluting git history and keeps docs/ restricted to canonical operational runbooks instead of workspace notes.
test('strategy YAMLs are gitignored except minimal template and CI fixtures', () => {
  const ignoredSamples = [
    'configs/strategies/automated/sample.yaml',
    'configs/strategies/curated/custom_alpha.yaml',
    'configs/strategies/options/curated/sample.yaml',
  ];
  for (const relPath of ignoredSamples) {
    const ignored = git(['check-ignore', '--no-index', relPath]);
    assert.equal(ignored.status, 0, `${relPath} must be ignored by .gitignore`);
  }

  const tracked = git(['ls-files', 'configs/strategies']);
  assert.equal(tracked.status, 0, tracked.stderr);
  const trackedFiles = tracked.stdout.split(/\r?\n/).filter(Boolean).sort();
  assert.deepEqual(trackedFiles, [
    'configs/strategies/_template.yaml',
    'configs/strategies/curated/mean_reversion.yaml',
    'configs/strategies/fixtures/paper_dca_test.yaml',
  ]);
});

test('docs/ contains only canonical runbooks and explicitly allowed docs', () => {
  const tracked = git(['ls-files', 'docs']);
  assert.equal(tracked.status, 0, tracked.stderr);
  const trackedDocs = tracked.stdout.split(/\r?\n/).filter(Boolean).sort();
  const explicitAllowlist = new Set(['docs/dashboard_terminal_wireframe.md']);
  const unexpectedDocs = trackedDocs.filter(
    (relPath) => !relPath.startsWith('docs/runbooks/') && !explicitAllowlist.has(relPath),
  );
  assert.deepEqual(unexpectedDocs, [], `Unexpected non-runbook files in docs/: ${unexpectedDocs.join(', ')}`);
});

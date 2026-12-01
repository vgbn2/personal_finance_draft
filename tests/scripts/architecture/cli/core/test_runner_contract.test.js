'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  DEFAULT_TEST_CONCURRENCY,
  RAG_REPORTER,
  DEFAULT_TEST_TARGETS,
  buildBatchArgs,
  buildFileArgs,
  checkSupportsTestIsolationNone,
  resolveTargets,
  runnerConcurrency,
  sourceRevision,
  splitRunnerArgs,
  withoutConcurrency,
} = require('../../../../run_node_tests.js');
const packageJson = require('../../../../../package.json');
const entrypoint = fs.readFileSync(
  path.resolve(__dirname, '../../../../../tests/run_test_entrypoint.js'),
  'utf8',
);

test('svconsole-update scopes npm updates and stops before later gates on failure', () => {
  assert.equal(packageJson.scripts['svconsole-update'],
    'node tools/dev/update_packages.js && npm run test:core && npm test');
});

test('update wrapper preserves npmrc policy in a real offline npm workspace', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'npm-update-policy-'));
  try {
    const wrapper = path.resolve(__dirname, '../../../../../tools/dev/update_packages.js');
    fs.mkdirSync(path.join(root, 'child'));
    fs.writeFileSync(path.join(root, 'child/package.json'), JSON.stringify({ name: 'policy-child', version: '1.0.0' }));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
      name: 'policy-root', private: true, workspaces: ['child'],
      scripts: { probe: `node ${JSON.stringify(wrapper)} --offline --dry-run` },
    }));
    const policy = 'allow-scripts=9router\n';
    fs.writeFileSync(path.join(root, '.npmrc'), policy);
    const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'probe'], {
      cwd: root, encoding: 'utf8', shell: process.platform === 'win32',
      env: { ...process.env, npm_config_allow_scripts: '9router', npm_config_cache: path.join(root, 'cache') },
      timeout: 30000,
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(fs.readFileSync(path.join(root, '.npmrc'), 'utf8'), policy);
    assert.equal(fs.existsSync(path.join(root, 'node_modules')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('each Node test file runs without a second isolation layer and keeps canonical reporters', () => {
  const target = '/fixture/example.test.js';
  assert.deepEqual(buildFileArgs([], target), [
    '--test',
    ...(checkSupportsTestIsolationNone() ? ['--test-isolation=none'] : []),
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    `--test-reporter=${RAG_REPORTER}`,
    '--test-reporter-destination=stderr',
    target,
  ]);
});

test('buildBatchArgs combines multiple targets with native test concurrency and RAG reporter', () => {
  const targets = ['/fixture/a.test.js', '/fixture/b.test.js'];
  assert.deepEqual(buildBatchArgs([], targets, 4), [
    '--test',
    ...(checkSupportsTestIsolationNone() ? ['--test-isolation=none'] : []),
    '--test-concurrency=4',
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    `--test-reporter=${RAG_REPORTER}`,
    '--test-reporter-destination=stderr',
    ...targets,
  ]);
});

test('runner options precede a file and concurrency controls file workers, not nested isolation', () => {
  const options = ['--test-concurrency', '3', '--test-name-pattern', 'central host', '--test-reporter=dot'];
  assert.deepEqual(buildFileArgs(options, '/fixture/example.test.js'), [
    '--test',
    ...(checkSupportsTestIsolationNone() ? ['--test-isolation=none'] : []),
    '--test-name-pattern',
    'central host',
    '--test-reporter=dot',
    '/fixture/example.test.js',
  ]);
  assert.equal(runnerConcurrency(options), 3);
  assert.deepEqual(withoutConcurrency(options), [
    '--test-name-pattern',
    'central host',
    '--test-reporter=dot',
  ]);
});

test('an explicit test file replaces broad discovery for a focused run', () => {
  const target = 'tests/scripts/lib/file_lock.test.js';
  assert.deepEqual(splitRunnerArgs(['--', target]).targets, [target]);
  assert.deepEqual(resolveTargets([target]), [path.resolve(target)]);
  assert.equal(runnerConcurrency(['--test-concurrency=2']), 2);
  assert.equal(runnerConcurrency([]), DEFAULT_TEST_CONCURRENCY);
});

test('default discovery expands only canonical test trees into isolated file jobs', () => {
  const resolved = resolveTargets([]);
  assert.ok(resolved.length > 0);
  assert.ok(resolved.every((target) => target.endsWith('.test.js')));
  assert.ok(resolved.every((target) => (
    target.includes(`${path.sep}tests${path.sep}scripts${path.sep}`)
    || target.includes(`${path.sep}tests${path.sep}web${path.sep}`)
    || target.includes(`${path.sep}tests${path.sep}analysis${path.sep}`)
    || target.includes(`${path.sep}backend${path.sep}api${path.sep}tests${path.sep}`)
  )));
  assert.deepEqual(DEFAULT_TEST_TARGETS, [
    'tests/scripts/**/*.test.js',
    'tests/web/**/*.test.js',
    'tests/analysis/**/*.test.js',
    'backend/api/tests/**/*.test.js',
  ]);
});

test('runner failure records carry a source revision', () => {
  assert.equal(sourceRevision({ SOVEREIGN_SOURCE_REVISION: 'fixture-revision' }), 'fixture-revision');
  assert.match(sourceRevision({}), /^[0-9a-f]+$|^unknown$/);
});

test('every root Node test script routes failures through the RAG reporter', () => {
  const nodeTestScripts = Object.entries(packageJson.scripts)
    .filter(([name, command]) => name === 'test' || name.startsWith('test:'))
    .filter(([name, command]) => name === 'test'
      || String(command).includes('.test.js')
      || String(command).includes('run_node_tests.js'));

  assert.ok(nodeTestScripts.length > 0);
  for (const [name, command] of nodeTestScripts) {
    if (name === 'test') {
      assert.equal(command, 'node tests/run_test_entrypoint.js');
      continue;
    }
    assert.match(command, /node tests\/run_node_tests\.js/, `${name} bypasses the RAG-aware runner`);
    assert.doesNotMatch(command, /\bnode --test\b/, `${name} invokes the raw Node test runner`);
  }
});

test('normal npm test builds the isolated Alpaca contract before discovery', () => {
  assert.match(entrypoint, /ALPACA_CONTRACT_ROOT: root/);
  assert.match(entrypoint, /['"]build['"]/);
  assert.match(entrypoint, /run_node_tests\.js/);
  assert.match(entrypoint, /gatewayBuildStatus/);
});

test('canonical native and secret checks log command-level failures for RAG', () => {
  assert.match(packageJson.scripts['test:core'], /run_logged_command\.js --label native-build/);
  assert.match(packageJson.scripts['test:core'], /run_logged_command\.js --label native-ctest/);
  assert.match(packageJson.scripts['test:secrets'], /run_logged_command\.js --label secret-scan/);
});

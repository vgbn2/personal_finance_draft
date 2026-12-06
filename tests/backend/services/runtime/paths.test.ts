const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  BACKEND_CANDIDATES,
  REPO_ROOT,
  buildBackendCandidates,
  findBackendBinary,
  findNodeCli,
  findTool,
} = require('../../../../backend/services/runtime/paths.ts');

test('backend discovery includes the standard single-config CMake output', () => {
  const binaryName = process.platform === 'win32' ? 'sovereign_wealth.exe' : 'sovereign_wealth';
  const expected = path.join(REPO_ROOT, 'backend', 'cpp_core', 'build', binaryName);
  assert.equal(BACKEND_CANDIDATES.includes(expected), true);
});

test('discovery retains platform paths, environment precedence, real file lookup and honest absence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-paths-'));
  const previous = process.env.FINANCE_TEST_TOOL;
  try {
    const candidate = path.join(root, 'backend', 'cpp_core', 'build', 'sovereign_wealth');
    fs.mkdirSync(path.dirname(candidate), { recursive: true });
    fs.writeFileSync(candidate, 'fixture only; never executed');
    assert.equal(findBackendBinary({ repoRoot: root, env: {} }), candidate);
    const override = path.join(root, 'override');
    fs.writeFileSync(override, 'explicit fixture');
    assert.equal(findBackendBinary({ repoRoot: root, env: { SOVEREIGN_BACKEND_BIN: override } }), override);
    assert.equal(findBackendBinary({ repoRoot: root, env: {}, existsSync: () => false }), null);
    assert.equal(buildBackendCandidates('C:\\finance', 'win32')[0], 'C:\\finance\\build\\core\\bin\\sovereign_wealth.exe');
    assert.equal(buildBackendCandidates('/finance', 'linux')[0], '/finance/build/core/bin/sovereign_wealth');
    assert.ok(findNodeCli()?.endsWith('frontend/cli/sovereign_cli.ts'));
    process.env.FINANCE_TEST_TOOL = override;
    assert.equal(findTool('absent-fixture-tool', 'FINANCE_TEST_TOOL'), override);
    assert.equal(findTool('invalid; touch should-never-exist'), null);
  } finally {
    if (previous === undefined) delete process.env.FINANCE_TEST_TOOL;
    else process.env.FINANCE_TEST_TOOL = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

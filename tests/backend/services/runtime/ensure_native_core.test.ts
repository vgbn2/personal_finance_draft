const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ensureNativeCore } = require('../../../../backend/services/runtime/ensure_native_core.ts');

function temporaryProject(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ensure-native-core-'));
  fs.writeFileSync(path.join(root, 'CMakeLists.txt'), [
    'cmake_minimum_required(VERSION 3.15)',
    'project(native_helper_fixture LANGUAGES CXX)',
    'add_executable(sovereign_wealth main.cpp)',
    'set_target_properties(sovereign_wealth PROPERTIES CXX_STANDARD 20 CXX_STANDARD_REQUIRED ON)',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'main.cpp'), 'int main() { return 0; }\n');
  return root;
}

test('ensureNativeCore configures and builds a real isolated CMake target and returns its binary', () => {
  const root = temporaryProject();
  try {
    const binary = ensureNativeCore({ repoRoot: root, silent: true });
    assert.ok(binary);
    assert.equal(binary, path.join(root, 'builds', 'native', 'sovereign_wealth'));
    assert.equal(fs.statSync(binary).isFile(), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ensureNativeCore respects SOVEREIGN_DISABLE_CPP without touching the project', () => {
  const root = temporaryProject();
  const prior = process.env.SOVEREIGN_DISABLE_CPP;
  process.env.SOVEREIGN_DISABLE_CPP = 'true';
  try {
    assert.equal(ensureNativeCore({ repoRoot: root, silent: true }), null);
    assert.equal(fs.existsSync(path.join(root, 'builds')), false);
  } finally {
    if (prior === undefined) delete process.env.SOVEREIGN_DISABLE_CPP;
    else process.env.SOVEREIGN_DISABLE_CPP = prior;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

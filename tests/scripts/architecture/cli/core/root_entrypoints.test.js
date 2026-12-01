'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '../../../../../');

test('root launcher dispatches help to the current frontend CLI', () => {
  const result = spawnSync(path.join(root, 'sv'), ['--help'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10000,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Sovereign CLI/);
  assert.match(fs.readFileSync(path.join(root, 'sv'), 'utf8'), /frontend\/cli-tui\/sovereign_cli\.js/);
});

test('root native test target builds before CTest in the supported build directory', () => {
  const makefile = fs.readFileSync(path.join(root, 'Makefile'), 'utf8');

  assert.match(makefile, /^build-core:\n\tcmake -S \. -B build\n\tcmake --build build$/m);
  assert.match(makefile, /^test: build-core\n\tctest --test-dir build\/backend\/cpp_core --output-on-failure --no-tests=error$/m);
});

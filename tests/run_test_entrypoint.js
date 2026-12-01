'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: {
      ...process.env,
      ALPACA_CONTRACT_ROOT: root,
    },
    stdio: 'inherit',
  });

  if (result.error) {
    console.error(result.error.message);
    return 1;
  }

  if (result.signal) {
    return 1;
  }

  return result.status ?? 1;
}

const aggregateStatus = run(process.execPath, [
  path.join(root, 'tests', 'run_node_tests.js'),
  ...process.argv.slice(2),
]);

if (aggregateStatus !== 0) {
  process.exitCode = aggregateStatus;
} else {
  process.exitCode = run(process.env.npm_execpath || 'npm', [
    'run',
    'test:alpaca-contract',
  ]);
}

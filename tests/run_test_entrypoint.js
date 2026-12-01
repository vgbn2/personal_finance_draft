'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const environment = {
  ...process.env,
  ALPACA_CONTRACT_ROOT: root,
};

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: environment,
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

const gatewayBuildStatus = run(process.env.npm_execpath || 'npm', [
  '--prefix',
  path.join(root, 'backend/execution'),
  'run',
  'build',
]);

if (gatewayBuildStatus !== 0) {
  process.exitCode = gatewayBuildStatus;
} else {
  process.exitCode = run(process.execPath, [
    path.join(root, 'tests', 'run_node_tests.js'),
    ...process.argv.slice(2),
  ]);
}

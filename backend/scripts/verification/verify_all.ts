#!/usr/bin/env node

const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const path = require('node:path') as typeof import('node:path');

function selectedChecks(): Array<[string, string[]]> {
  const offline = process.argv.includes('--offline');
  const includeGlobal = process.argv.includes('--include-global');
  const checks: Array<[string, string[]]> = [
    ['headway_mt5_check.ts', []],
    ['auth_check.ts', []],
    ['quote_inputs.ts', []],
    ['symbol_inventory.ts', []],
  ];

  if (!offline) {
    checks.push(['crypto_quotes.ts', []]);
    checks.push(['region_snapshot.ts', []]);
    if (includeGlobal) checks.push(['states_all.ts', []]);
  }

  return checks;
}

function runCheck(script: string, args: string[]): boolean {
  const scriptPath = path.join(__dirname, script);
  console.log(`\n=== ${script} ===`);
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: path.resolve(__dirname, '..', '..'),
    env: process.env,
    encoding: 'utf8',
  });

  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);

  return result.status === 0;
}

function main(): void {
  let ok = true;
  for (const [script, args] of selectedChecks()) {
    ok = runCheck(script, args) && ok;
  }
  if (!ok) process.exitCode = 1;
}

main();

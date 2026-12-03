import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../../frontend/cli/main.ts', import.meta.url));

test('TypeScript CLI invokes real C++ kernels and retains warmup positions', () => {
  for (const name of ['sma', 'ema', 'rsi']) {
    const result = spawnSync(process.execPath, [cli, name, '3', '1', '2', '3', '4', '5'], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), name === 'rsi'
      ? [null, null, null, 100, 100]
      : [null, null, 2, 3, 4]);
  }
});

test('Native trust boundary rejects invalid arguments without a success payload', () => {
  for (const args of [[], ['bad', '2', '1'], ['ema', '0', '1'],
    ['ema', '-1', '1'], ['ema', '2x', '1'], ['ema', '2', 'NaN'],
    ['ema', '2', 'Infinity'], ['ema', '2', '1junk']]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 1, JSON.stringify(args));
    assert.equal(result.stdout, '');
    assert.notEqual(result.stderr.trim(), '');
  }
});

test('Missing native executable fails visibly', () => {
  const result = spawnSync(process.execPath, [cli, 'ema', '2', '1', '2'], {
    encoding: 'utf8',
    env: { ...process.env, FINANCE_NATIVE_PATH: '/nonexistent/finance-indicators' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ENOENT/);
  assert.equal(result.stdout, '');
});

test('sv bash wrapper and sv.ps1 script forward arguments and propagate exit codes', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const bashScript = fileURLToPath(new URL('../../../sv', import.meta.url));
  const bashRes = spawnSync(bashScript, ['sma', '3', '1', '2', '3', '4', '5'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(bashRes.status, 0, bashRes.stderr);
  assert.deepEqual(JSON.parse(bashRes.stdout), [null, null, 2, 3, 4]);

  const pwshCheck = spawnSync('which', ['pwsh'], { encoding: 'utf8' });
  if (pwshCheck.status === 0) {
    const ps1Script = fileURLToPath(new URL('../../../sv.ps1', import.meta.url));
    const psRes = spawnSync('pwsh', ['-File', ps1Script, 'sma', '3', '1', '2', '3', '4', '5'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(psRes.status, 0, psRes.stderr);
    assert.deepEqual(JSON.parse(psRes.stdout), [null, null, 2, 3, 4]);
  }
});

test('start_local.sh and start_local.ps1 launchers pass syntax and non-destructive inspection', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const bashLauncher = fileURLToPath(new URL('../../../start_local.sh', import.meta.url));
  const bashSyntax = spawnSync('bash', ['-n', bashLauncher], { cwd: root, encoding: 'utf8' });
  assert.equal(bashSyntax.status, 0, bashSyntax.stderr);

  const pwshCheck = spawnSync('which', ['pwsh'], { encoding: 'utf8' });
  if (pwshCheck.status === 0) {
    const psLauncher = fileURLToPath(new URL('../../../start_local.ps1', import.meta.url));
    const psSyntax = spawnSync('pwsh', ['-Command', `Get-Command '${psLauncher}'`], {
      cwd: root, encoding: 'utf8',
    });
    assert.equal(psSyntax.status, 0, psSyntax.stderr);
  }
});

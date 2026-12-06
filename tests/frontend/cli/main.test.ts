import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../../frontend/cli/main.ts', import.meta.url));
const pkgPath = fileURLToPath(new URL('../../../package.json', import.meta.url));

test('TypeScript CLI prints version and help and rejects unknown commands', () => {
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version: string };
  const ver = spawnSync(process.execPath, [cli, '--version'], { encoding: 'utf8' });
  assert.equal(ver.status, 0, ver.stderr);
  assert.equal(ver.stdout.trim(), `v${pkg.version}`);

  const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Sovereign CLI/);

  const bad = spawnSync(process.execPath, [cli, 'nonexistent-command-xyz'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout + bad.stderr, /Unknown command/);
});

test('sv bash wrapper and sv.ps1 script forward arguments and propagate exit codes', () => {
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version: string };
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const bashScript = fileURLToPath(new URL('../../../sv', import.meta.url));
  const bashRes = spawnSync(bashScript, ['--version'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(bashRes.status, 0, bashRes.stderr);
  assert.equal(bashRes.stdout.trim(), `v${pkg.version}`);

  const bashErr = spawnSync(bashScript, ['nonexistent-command-xyz'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(bashErr.status, 1);

  const pwshCheck = spawnSync('which', ['pwsh'], { encoding: 'utf8' });
  if (pwshCheck.status === 0) {
    const ps1Script = fileURLToPath(new URL('../../../sv.ps1', import.meta.url));
    const psRes = spawnSync('pwsh', ['-File', ps1Script, '--version'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(psRes.status, 0, psRes.stderr);
    assert.equal(psRes.stdout.trim(), `v${pkg.version}`);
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

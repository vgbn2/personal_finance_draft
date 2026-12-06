import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));

test('emitted CLI runs against isolated real configs without network, writes, or child processes', () => {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-emitted-cli-'));
  try {
    const config = path.join(stage, 'tsconfig.json');
    fs.writeFileSync(config, JSON.stringify({
      extends: path.join(root, 'tsconfig.json'),
      compilerOptions: {
        noEmit: false,
        outDir: path.join(stage, 'builds', 'ts'),
        typeRoots: [path.join(root, 'node_modules', '@types')],
      },
    }));
    const build = spawnSync(process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', config], {
      cwd: root, encoding: 'utf8', timeout: 60_000,
    });
    assert.ifError(build.error);
    assert.equal(build.status, 0, build.stdout + build.stderr);
    fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ type: 'commonjs' }));
    fs.copyFileSync(path.join(root, 'package.json'), path.join(stage, 'builds', 'ts', 'package.json'));
    for (const dir of ['api', 'data', 'execution', 'mcp', 'research', 'services']) {
      const targetDir = path.join(stage, 'builds', 'ts', 'backend', dir);
      fs.mkdirSync(targetDir, { recursive: true });
      fs.copyFileSync(path.join(root, 'backend', dir, 'package.json'), path.join(targetDir, 'package.json'));
    }
    fs.cpSync(path.join(root, 'shared', 'fixtures'), path.join(stage, 'builds', 'ts', 'shared', 'fixtures'), { recursive: true });
    const markets = path.join(stage, 'configs', 'markets');
    fs.mkdirSync(markets, { recursive: true });
    for (const file of ['data_sources.yaml', 'options_data.yaml']) {
      fs.copyFileSync(path.join(root, 'configs', 'markets', file), path.join(markets, file));
    }
    const main = path.join(stage, 'builds', 'ts', 'frontend', 'cli', 'main.js');
    const probe = [
      'globalThis.fetch = async () => { throw new Error("dry-run attempted network access"); };',
      `process.argv = [process.execPath, ${JSON.stringify(main)}, 'data', 'equity-deep-backfill', '--symbol', 'AAPL', '--days', '30', '--base-tf', '5m', '--dry-run', '--json'];`,
      `const cli = await import(${JSON.stringify(pathToFileURL(main).href)});`,
      'const mainFn = cli.main ?? cli.default?.main;',
      'const code = await mainFn();',
      'process.exitCode = Number.isInteger(code) ? code : 0;',
    ].join('\n');
    const result = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${stage}`, '--input-type=module', '-e', probe], {
      cwd: stage,
      env: { SOVEREIGN_SKIP_DOTENV: '1' },
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    const payload = JSON.parse(result.stdout) as Record<string, unknown>;
    assert.equal(payload.ok, true);
    assert.equal(payload.dry_run, true);
    assert.equal(payload.provider, 'alpaca');
    assert.equal(payload.timeframe, '5m');
    assert.deepEqual(payload.symbol_list, ['AAPL']);
    assert.equal(fs.existsSync(path.join(stage, 'storage')), false);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
});

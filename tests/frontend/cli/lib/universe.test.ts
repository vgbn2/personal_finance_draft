import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

test('full universe retains first grid identity, source symbol deduplication, and cached history', () => {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-universe-'));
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
    for (const dir of ['api', 'data', 'execution', 'mcp', 'research', 'services']) {
      const targetDir = path.join(stage, 'builds', 'ts', 'backend', dir);
      fs.mkdirSync(targetDir, { recursive: true });
      fs.copyFileSync(path.join(root, 'backend', dir, 'package.json'), path.join(targetDir, 'package.json'));
    }
    const markets = path.join(stage, 'configs', 'markets');
    fs.mkdirSync(markets, { recursive: true });
    fs.writeFileSync(path.join(markets, 'data_sources.yaml'), [
      'sources:',
      '  equities:',
      '    enabled: true',
      '    symbols: [AAPL, FLAT]',
      '    universe_matrix:',
      '      grid:',
      '        USA:',
      '          tech: [AAPL, GRID]',
      '  crypto:',
      '    enabled: true',
      '    symbols: [AAPL, BTCUSDT]',
      '  weather:',
      '    enabled: true',
      '    symbols: [HIDDEN]',
    ].join('\n'));
    const history = path.join(stage, 'storage', 'data', 'cache', 'equities');
    fs.mkdirSync(history, { recursive: true });
    fs.writeFileSync(path.join(history, 'backtest_history.json'), JSON.stringify({ sources: [
      { symbol: 'GRID', family: 'crypto' },
      { symbol: 'HISTORY', family: 'equities' },
      { underlying: 'OPTION', family: 'stock_options' },
      { metric: 'NO_WEATHER', family: 'weather' },
    ] }));
    const moduleUrl = pathToFileURL(path.join(stage, 'builds', 'ts', 'frontend', 'cli', 'lib', 'utils.js')).href;
    const probe = `globalThis.fetch = async () => { throw new Error('unexpected network'); };
      const { get_Full_Universe_Symbols } = await import(${JSON.stringify(moduleUrl)});
      process.stdout.write(JSON.stringify(await get_Full_Universe_Symbols()));`;
    const run = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${stage}`, '--input-type=module', '-e', probe], {
      cwd: stage, env: { SOVEREIGN_SKIP_DOTENV: '1' }, encoding: 'utf8', timeout: 15_000,
    });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, '');
    assert.deepEqual(JSON.parse(run.stdout), [
      { symbol: 'AAPL', family: 'equities', market: 'USA', sector: 'tech', coordinate_id: 'USA-TECH-AAPL' },
      { symbol: 'GRID', family: 'equities', market: 'USA', sector: 'tech', coordinate_id: 'USA-TECH-GRID' },
      { symbol: 'FLAT', family: 'equities', market: null, sector: null, coordinate_id: 'FLAT' },
      { symbol: 'BTCUSDT', family: 'crypto', market: null, sector: null, coordinate_id: 'BTCUSDT' },
      { symbol: 'HISTORY', family: 'equities', market: null, sector: null, coordinate_id: 'HISTORY' },
      { symbol: 'OPTION', family: 'stock_options', market: null, sector: null, coordinate_id: 'OPTION' },
    ]);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
});

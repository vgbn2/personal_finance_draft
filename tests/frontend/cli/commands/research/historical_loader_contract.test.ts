import { test } from 'node:test';
import os from 'node:os';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CURRENT_DIR, '../../../../../');
const TEMP_BASE = os.tmpdir();

function syncAllowlistedTree(sourceRoot: string, targetRoot: string): void {
  // What: Shallow allowlist tree synchronizer for isolated test workspaces.
  // How: Copies only allowlisted source directories and manifests into targetRoot.
  // Why: Avoids duplicating large runtime/storage artifacts; full container/chroot is only needed if native addons must rebuild.
  const allowlist = [
    'backend',
    'frontend',
    'configs',
    'package.json',
    'tsconfig.json',
  ];

  for (const item of allowlist) {
    const src = path.join(sourceRoot, item);
    const dst = path.join(targetRoot, item);

    if (!fs.existsSync(src)) {
      continue;
    }

    fs.cpSync(src, dst, {
      recursive: true,
      force: true,
      filter: (entry) => {
        const rel = path.relative(sourceRoot, entry);
        const base = path.basename(entry);
        if (
          base.startsWith('.env') ||
          base === 'node_modules' ||
          base === '.git'
        ) {
          return false;
        }
        if (rel === 'storage' || rel.startsWith('storage' + path.sep)) {
          return false;
        }
        if (rel === 'data' || rel.startsWith('data' + path.sep)) {
          return false;
        }
        return true;
      },
    });
  }

  const targetNodeModules = path.join(targetRoot, 'node_modules');
  const sourceNodeModules = path.join(sourceRoot, 'node_modules');
  if (!fs.existsSync(targetNodeModules) && fs.existsSync(sourceNodeModules)) {
    fs.symlinkSync(sourceNodeModules, targetNodeModules, 'dir');
  }

  const nativeBinaryName = process.platform === 'win32' ? 'sovereign_wealth.exe' : 'sovereign_wealth';
  const sourceNativeBin = path.join(sourceRoot, 'build', 'core', nativeBinaryName);
  const targetNativeBin = path.join(targetRoot, 'build', 'core', nativeBinaryName);
  if (fs.existsSync(sourceNativeBin)) {
    fs.mkdirSync(path.dirname(targetNativeBin), { recursive: true });
    fs.copyFileSync(sourceNativeBin, targetNativeBin);
  }
}

function hashDirectory(dir: string): string {
  if (!fs.existsSync(dir)) {
    return 'EMPTY_OR_NONEXISTENT';
  }
  const hash = crypto.createHash('sha256');
  function walk(current: string): void {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      const relPath = path.relative(dir, fullPath);
      hash.update(relPath);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        hash.update(fs.readFileSync(fullPath));
      }
    }
  }
  walk(dir);
  return hash.digest('hex');
}

test('historical loader characterization: isolated execution with real paths', async (t) => {
  if (!fs.existsSync(TEMP_BASE)) {
    fs.mkdirSync(TEMP_BASE, { recursive: true });
  }
  const scratchRoot = fs.mkdtempSync(path.join(TEMP_BASE, 'finance-loader-'));

  t.after(() => {
    if (fs.existsSync(scratchRoot)) {
      fs.rmSync(scratchRoot, { recursive: true, force: true });
    }
  });

  // Step 1: Initialize isolated scratch environment
  await t.test('1. initializes disposable scratch root with strict allowlist and zero secrets', () => {
    syncAllowlistedTree(REPO_ROOT, scratchRoot);

    assert.strictEqual(
      fs.existsSync(path.join(scratchRoot, 'backend')),
      true,
      'backend source must exist in scratch',
    );
    assert.strictEqual(
      fs.existsSync(path.join(scratchRoot, 'backend', 'data')),
      true,
      'backend/data modules must exist in scratch',
    );
    assert.strictEqual(
      fs.existsSync(path.join(scratchRoot, 'frontend')),
      true,
      'frontend source must exist in scratch',
    );
    assert.strictEqual(
      fs.existsSync(path.join(scratchRoot, 'configs')),
      true,
      'configs must exist in scratch',
    );
    assert.strictEqual(
      fs.existsSync(path.join(scratchRoot, '.env')),
      false,
      'env file must NOT be copied to scratch',
    );
    assert.strictEqual(
      fs.existsSync(path.join(scratchRoot, 'storage')),
      false,
      'canonical storage must NOT be copied to scratch',
    );
  });

  // Step 2: Write fixture data_sources.yaml and child contract test script to scratch root
  const fixtureYaml = `sources:
  equities:
    enabled: true
    providers: ["yahoo"]
    symbols: ["AAPL", "MSFT", "NVDA", "TSLA"]
    timeframes: ["1d", "5m"]
  indices:
    enabled: false
    providers: ["yahoo"]
    symbols: ["SPX"]
    timeframes: ["1d"]
  commodities:
    enabled: false
    providers: ["yahoo"]
    symbols: ["GC=F"]
    timeframes: ["1d"]
  fx:
    enabled: false
    providers: ["yahoo"]
    symbols: ["EURUSD"]
    timeframes: ["1d"]
  crypto:
    enabled: false
    providers: ["binance"]
    symbols: ["BTCUSDT"]
    timeframes: ["1d"]
  pmi:
    enabled: false
    providers: []
    series: []
  macro:
    enabled: false
    providers: []
    series: []
`;
  fs.writeFileSync(
    path.join(scratchRoot, 'configs', 'markets', 'data_sources.yaml'),
    fixtureYaml,
    'utf8',
  );

  const childScriptPath = path.join(scratchRoot, 'child_loader_contract.test.mjs');
  const childScriptSource = `
import { test, mock } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

const interceptedUrls = [];
let injectNvdaFailure = false;
let capturedNvdaDiagnostic = null;
let injectNvdaWriteFailure = false;

const realCommon = await import('./backend/data/providers/common.ts');

mock.module('./backend/data/providers/common.ts', {
  exports: {
    ...realCommon,
    fetchJson: async (url) => {
      const urlStr = String(url);
      interceptedUrls.push(urlStr);

      if (injectNvdaWriteFailure && urlStr.includes('NVDA')) {
        const scopedPath = path.join(realCommon.REPO_ROOT, 'storage', 'data', 'cache', 'last_fetch_scoped.json');
        fs.mkdirSync(scopedPath, { recursive: true });
      }
      if (injectNvdaWriteFailure && urlStr.includes('TSLA')) {
        const scopedPath = path.join(realCommon.REPO_ROOT, 'storage', 'data', 'cache', 'last_fetch_scoped.json');
        fs.rmdirSync(scopedPath);
        injectNvdaWriteFailure = false;
      }

      if (urlStr.includes('NVDA') && injectNvdaFailure) {
        throw new Error('Simulated upstream network failure for NVDA');
      }

      if (urlStr.includes('TSLA') && injectNvdaFailure) {
        const scopedPath = path.join(realCommon.REPO_ROOT, 'storage', 'data', 'cache', 'last_fetch_scoped.json');
        if (fs.existsSync(scopedPath)) {
          const content = JSON.parse(fs.readFileSync(scopedPath, 'utf8'));
          capturedNvdaDiagnostic = content.errors?.find((e) => e.symbol === 'NVDA') || null;
        }
      }

      if (urlStr.includes('yahoo.com')) {
        const now = Math.floor(Date.now() / 1000);
        if (urlStr.includes('interval=5m')) {
          const recentDay = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
          const inSessionIso = recentDay + 'T15:30:00.000Z';
          const outOfSessionIso = recentDay + 'T05:00:00.000Z';
          const inSessionSec = Math.floor(Date.parse(inSessionIso) / 1000);
          const outOfSessionSec = Math.floor(Date.parse(outOfSessionIso) / 1000);
          return {
            chart: {
              result: [{
                timestamp: [inSessionSec, outOfSessionSec],
                indicators: {
                  quote: [{
                    open: [150, 151],
                    high: [155, 156],
                    low: [148, 149],
                    close: [152, 153],
                    volume: [1000, 2000],
                  }],
                },
              }],
            },
          };
        }
        return {
          chart: {
            result: [{
              timestamp: [now - 86400, now],
              indicators: {
                quote: [{
                  open: [150, 152],
                  high: [155, 156],
                  low: [148, 150],
                  close: [152, 154],
                  volume: [1000, 2000],
                }],
              },
            }],
          },
        };
      }

      if (urlStr.includes('binance.com')) {
        const now = Date.now();
        return [
          [now - 86400000, '50000', '51000', '49000', '50500', '10'],
          [now, '50500', '52000', '50000', '51500', '15'],
        ];
      }

      throw new Error('Egress blocked: unmocked URL ' + urlStr);
    },
    fetchText: async (url) => {
      throw new Error('Egress blocked: unmocked URL ' + String(url));
    },
  },
});

const { loadHistoricalSources } = await import('./frontend/cli/commands/research/research_sources.ts');
const { readTsIndex } = await import('./backend/data/storage/ts_index_storage.ts');
const { REPO_ROOT } = await import('./backend/data/providers/common.ts');

test('child 1: selection default2 - selects first 2 symbols per family when unconstrained', async () => {
  interceptedUrls.length = 0;
  injectNvdaFailure = false;

  const res = await loadHistoricalSources(['--timeframe', '1d', '--days', '5']);
  assert.strictEqual(res.snapshot.mode, 'provider_history');
  assert.strictEqual(Object.hasOwn(res.snapshot, 'errors'), false, 'Historical envelope must not gain an errors field');
  assert.ok(res.snapshot.sources.length > 0);

  const symbols = interceptedUrls.map((u) => decodeURIComponent(u));
  assert.strictEqual(symbols.some((u) => u.includes('AAPL')), true, 'AAPL must be queried as 1st symbol');
  assert.strictEqual(symbols.some((u) => u.includes('MSFT')), true, 'MSFT must be queried as 2nd symbol');
  assert.strictEqual(symbols.some((u) => u.includes('NVDA')), false, 'NVDA (3rd symbol) must NOT be queried in default2');
  assert.strictEqual(symbols.some((u) => u.includes('TSLA')), false, 'TSLA (4th symbol) must NOT be queried in default2');
});

test('child 2: family filter - --family restricts backfill to selected family', async () => {
  interceptedUrls.length = 0;
  injectNvdaFailure = false;

  const res = await loadHistoricalSources(['--family', 'equities', '--symbol', 'AAPL', '--timeframe', '1d', '--days', '5']);
  assert.strictEqual(res.snapshot.mode, 'provider_history');
  assert.ok(res.snapshot.sources.every((s) => s.family === 'equities'));
});

test('child 3: symbol filter - --symbol overrides family defaults with exact set', async () => {
  interceptedUrls.length = 0;
  injectNvdaFailure = false;

  const res = await loadHistoricalSources(['--symbol', 'NVDA,TSLA', '--timeframe', '1d', '--days', '5']);
  assert.strictEqual(res.snapshot.mode, 'provider_history');
  const symbols = interceptedUrls.map((u) => decodeURIComponent(u));
  assert.strictEqual(symbols.some((u) => u.includes('NVDA')), true);
  assert.strictEqual(symbols.some((u) => u.includes('TSLA')), true);
  assert.strictEqual(symbols.some((u) => u.includes('AAPL')), false);
  assert.strictEqual(symbols.some((u) => u.includes('MSFT')), false);
});

test('child 4: timeframe filter - --timeframe restricts backfill to single timeframe', async () => {
  interceptedUrls.length = 0;
  injectNvdaFailure = false;

  const res = await loadHistoricalSources(['--family', 'equities', '--symbol', 'AAPL', '--timeframe', '1d', '--days', '5']);
  assert.strictEqual(res.snapshot.mode, 'provider_history');
  assert.strictEqual(res.snapshot.backfill_windows.length, 1);
  assert.strictEqual(res.snapshot.backfill_windows[0].timeframe, '1d');
});

test('child 5: swallowed per-symbol failure - failure on real configured NVDA does not abort subsequent TSLA', async () => {
  interceptedUrls.length = 0;
  injectNvdaFailure = true;
  capturedNvdaDiagnostic = null;

  // Clear scratch storage so NVDA is not present in existingHistory from previous subtest
  const storageDir = path.join(REPO_ROOT, 'storage');
  if (fs.existsSync(storageDir)) {
    fs.rmSync(storageDir, { recursive: true, force: true });
  }

  const res = await loadHistoricalSources([
    '--family', 'equities',
    '--symbol', 'NVDA,TSLA',
    '--timeframe', '1d',
    '--days', '5',
  ]);

  assert.strictEqual(res.snapshot.mode, 'provider_history');

  // 1. Intercepted URL proves attempted request for configured symbol NVDA
  assert.strictEqual(
    interceptedUrls.some((u) => u.includes('NVDA')),
    true,
    'Intercepted URL must prove attempted request for configured symbol NVDA',
  );

  // 2. Diagnostic recorded in scoped cache
  assert.ok(capturedNvdaDiagnostic, 'Diagnostic error must be recorded for failed symbol NVDA');
  assert.ok(
    capturedNvdaDiagnostic.message.includes('Simulated upstream network failure for NVDA') ||
    capturedNvdaDiagnostic.message.includes('No equities provider resolved'),
    'Diagnostic message must record failure cause',
  );

  // 3. Intercepted URL proves attempted request for subsequent configured symbol TSLA
  assert.strictEqual(
    interceptedUrls.some((u) => u.includes('TSLA')),
    true,
    'Intercepted URL must prove attempted request for subsequent configured symbol TSLA',
  );

  // 4. Subsequent TSLA succeeded and populates sources and windows
  const tslaSources = res.snapshot.sources.filter((s) => s.symbol === 'TSLA');
  assert.ok(tslaSources.length > 0, 'Subsequent TSLA records must be loaded');
  const nvdaSources = res.snapshot.sources.filter((s) => s.symbol === 'NVDA');
  assert.strictEqual(nvdaSources.length, 0, 'Failed NVDA must have 0 records');
  assert.strictEqual(res.snapshot.backfill_windows.some((w) => w.symbol === 'TSLA'), true);
  assert.strictEqual(res.snapshot.backfill_windows.some((w) => w.symbol === 'NVDA'), false);
});

test('child 6: real validation, session guard rejection, persistence writes, and console filter restore', async () => {
  interceptedUrls.length = 0;
  injectNvdaFailure = false;

  const origLog = console.log;
  const origWarn = console.warn;

  const res = await loadHistoricalSources([
    '--family', 'equities',
    '--symbol', 'AAPL',
    '--timeframe', '5m',
    '--days', '5',
  ]);

  // A. Console filter restore evidence
  assert.strictEqual(console.log, origLog, 'console.log must be restored after backfill');
  assert.strictEqual(console.warn, origWarn, 'console.warn must be restored after backfill');

  assert.strictEqual(res.snapshot.mode, 'provider_history');

  // B. Session guard rejection evidence:
  const recentDay = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const inSessionIso = recentDay + 'T15:30:00.000Z';
  const outOfSessionIso = recentDay + 'T05:00:00.000Z';
  // In-session bar (15:30Z = 10:30 AM EST / 11:30 AM EDT) must be preserved
  assert.strictEqual(
    res.snapshot.sources.some((s) => s.timestamp === inSessionIso),
    true,
    'In-session intraday bar (10:30 AM ET) must be accepted by equity session guard',
  );
  // Out-of-session bar (05:00Z = 00:00 EST / 01:00 EDT) must be rejected and dropped
  assert.strictEqual(
    res.snapshot.sources.some((s) => s.timestamp === outOfSessionIso),
    false,
    'Out-of-session intraday bar (midnight ET) must be rejected and dropped by equity session guard',
  );

  // C. Persistence writes in disposable root
  const tsDir = path.join(REPO_ROOT, 'storage', 'data', 'ts');
  const cacheDir = path.join(REPO_ROOT, 'storage', 'data', 'cache');

  const partitionJson = path.join(cacheDir, 'equities', 'backtest_history.json');
  assert.strictEqual(fs.existsSync(partitionJson), true, 'Partitioned JSON must be written');
  const jsonContent = JSON.parse(fs.readFileSync(partitionJson, 'utf8'));
  assert.ok(Array.isArray(jsonContent.sources));
  assert.ok(jsonContent.sources.some((s) => s.symbol === 'AAPL'));

  const binFile = path.join(tsDir, 'AAPL_5m.bin');
  const metaFile = path.join(tsDir, 'AAPL_5m.meta.json');
  assert.strictEqual(fs.existsSync(binFile), true, 'AAPL_5m.bin must exist');
  assert.strictEqual(fs.existsSync(metaFile), true, 'AAPL_5m.meta.json must exist');
  assert.ok(fs.statSync(binFile).size > 0, 'Binary ts file size must be non-zero');

  const readBack = readTsIndex(tsDir, 'AAPL', '5m');
  assert.ok(readBack && readBack.length > 0, 'readTsIndex must read back written bars');
  assert.strictEqual(readBack[0].symbol, 'AAPL');
});

test('child 7: real persistence exception reaches loader catch and next symbol continues', async () => {
  const storageDir = path.join(REPO_ROOT, 'storage');
  fs.rmSync(storageDir, { recursive: true, force: true });
  interceptedUrls.length = 0;
  injectNvdaFailure = false;
  injectNvdaWriteFailure = true;
  const originalWarn = console.warn;
  const originalLog = console.log;
  const warnings = [];
  const captureWarn = (...items) => {
    warnings.push(items.join(' '));
  };
  console.warn = captureWarn;
  try {
    const result = await loadHistoricalSources([
      '--symbol', 'NVDA,TSLA',
      '--timeframe', '1d',
      '--days', '5',
    ]);
    assert.ok(warnings.some((line) => line.startsWith('[BACKFILL] Failed to load equities:NVDA:') && line.includes('EISDIR')));
    assert.ok(interceptedUrls.some((url) => url.includes('NVDA')));
    assert.ok(interceptedUrls.some((url) => url.includes('TSLA')));
    assert.strictEqual(result.snapshot.sources.some((record) => record.symbol === 'NVDA'), false);
    assert.ok(result.snapshot.sources.some((record) => record.symbol === 'TSLA'));
    assert.strictEqual(console.warn, captureWarn);
    assert.strictEqual(console.log, originalLog);
  } finally {
    injectNvdaWriteFailure = false;
    console.warn = originalWarn;
    console.log = originalLog;
  }
});

test('child 8: explicit symbol takes precedence over a conflicting family filter', async () => {
  interceptedUrls.length = 0;
  const result = await loadHistoricalSources([
    '--family', 'crypto',
    '--symbol', 'TSLA',
    '--timeframe', '1d',
    '--days', '5',
    '--force',
  ]);
  assert.ok(interceptedUrls.some((url) => url.includes('TSLA')));
  assert.strictEqual(interceptedUrls.some((url) => url.includes('binance.com')), false);
  assert.ok(result.snapshot.sources.some((record) => record.symbol === 'TSLA'));
  assert.ok(result.snapshot.sources.every((record) => record.family === 'equities'));
});

test('child 9: omitted timeframe uses configured order and historyForce remains supported', async () => {
  interceptedUrls.length = 0;
  const args = ['--symbol', 'AAPL', '--days', '5'];
  args.historyForce = true;
  const result = await loadHistoricalSources(args);
  assert.deepStrictEqual(
    result.snapshot.backfill_windows.map((window) => window.timeframe),
    ['1d', '5m'],
  );
  assert.ok(interceptedUrls.some((url) => url.includes('interval=1d')));
  assert.ok(interceptedUrls.some((url) => url.includes('interval=5m')));
});

test('child 10: real mass-backfill dry run plans scratch universe without provider requests', async () => {
  const { commandMassBackfill } = await import('./frontend/cli/commands/data/data_mass_backfill.ts');
  interceptedUrls.length = 0;
  const originalLog = console.log;
  const output = [];
  console.log = (value) => {
    output.push(String(value));
  };
  try {
    const exit = await commandMassBackfill([
      '--dry-run',
      '--force',
      '--binary-only',
      '--timeframes', '1d,5m',
      '--days', '5',
      '--concurrency', '1',
      '--json',
    ]);
    assert.strictEqual(exit, 0);
    const report = JSON.parse(output[0]);
    assert.strictEqual(report.dry_run, true);
    assert.strictEqual(report.force, true);
    assert.strictEqual(report.binary_only, true);
    assert.strictEqual(report.total_jobs, report.symbols * 2);
    assert.strictEqual(report.pending_jobs, report.total_jobs);
    assert.strictEqual(report.skipped_jobs, 0);
    assert.deepStrictEqual(report.timeframes, ['1d', '5m']);
    assert.strictEqual(interceptedUrls.length, 0);
  } finally {
    console.log = originalLog;
  }
});

test('child 11: real serial mass-backfill command persists and reports fixture records', async () => {
  const { commandMassBackfill } = await import('./frontend/cli/commands/data/data_mass_backfill.ts');
  interceptedUrls.length = 0;
  const originalLog = console.log;
  const originalWarn = console.warn;
  const output = [];
  const captureLog = (value) => {
    output.push(String(value));
  };
  console.log = captureLog;
  try {
    const exit = await commandMassBackfill([
      '--force',
      '--timeframes', '1d',
      '--days', '5',
      '--concurrency', '1',
      '--json',
    ]);
    assert.strictEqual(exit, 0);
    const report = JSON.parse(output[output.length - 1]);
    assert.strictEqual(report.type, 'mass_backfill_report');
    assert.strictEqual(report.successful, report.jobs);
    assert.strictEqual(report.errors, 0);
    assert.ok(report.records > 0);
    assert.ok(interceptedUrls.some((url) => url.includes('TSLA')));
    const records = readTsIndex(path.join(REPO_ROOT, 'storage', 'data', 'ts'), 'TSLA', '1d');
    assert.ok(records.length > 0);
    assert.strictEqual(console.log, captureLog);
    assert.strictEqual(console.warn, originalWarn);
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
});

test('child 13: backend historical entry works without CLI interception or console mutation', async () => {
  const { ingestMarketData } = await import('./backend/scripts/data_ops/ingest_market_data.ts');
  const originalLog = console.log;
  const originalWarn = console.warn;
  const result = await ingestMarketData({
    family: 'equities',
    historyDays: 5,
    symbol: 'TSLA',
    timeframe: '1d',
    force: true,
  });
  assert.ok(result.sources.some((record) => record.symbol === 'TSLA'));
  assert.strictEqual(Array.isArray(result.errors), true);
  assert.strictEqual(result.errors.length, 0);
  assert.strictEqual(console.log, originalLog);
  assert.strictEqual(console.warn, originalWarn);
});

test('child 14: backend backfill helper exposes pagination primitives without deleted CLI wrapper', async () => {
  const backfill = await import('./backend/data/ingestion/backfill.ts');
  assert.strictEqual(typeof backfill.fetchPaginated, 'function');
  assert.strictEqual(typeof backfill.fetchParallelBackfill, 'function');
  assert.strictEqual(Object.hasOwn(backfill, 'loadHistoricalMarketSources'), false);
  const result = await loadHistoricalSources([
    '--symbol', 'AAPL',
    '--days', '5',
    '--force',
  ]);
  assert.deepStrictEqual(result.snapshot.backfill_windows.map((window) => window.timeframe), ['1d', '5m']);
});

test('child 12: binary-only command retains nested ingestion persistence contract', async () => {
  const { commandMassBackfill } = await import('./frontend/cli/commands/data/data_mass_backfill.ts');
  fs.rmSync(path.join(REPO_ROOT, 'storage'), { recursive: true, force: true });
  const originalLog = console.log;
  const output = [];
  console.log = (value) => {
    output.push(String(value));
  };
  try {
    const exit = await commandMassBackfill([
      '--force',
      '--binary-only',
      '--timeframes', '1d',
      '--days', '5',
      '--concurrency', '1',
      '--json',
    ]);
    assert.strictEqual(exit, 0);
    const report = JSON.parse(output[output.length - 1]);
    assert.strictEqual(report.binary_only, true);
    assert.ok(report.records > 0);
    assert.ok(readTsIndex(path.join(REPO_ROOT, 'storage', 'data', 'ts'), 'TSLA', '1d').length > 0);
    assert.strictEqual(
      fs.existsSync(path.join(REPO_ROOT, 'storage', 'data', 'cache', 'equities', 'backtest_history.json')),
      true,
      'Existing nested ingestion writes JSON even when final mass command is binary-only',
    );
  } finally {
    console.log = originalLog;
  }
});
`;
  fs.writeFileSync(childScriptPath, childScriptSource, 'utf8');

  // Step 3: Run child test runner with module mocks at provider boundary
  await t.test('2. executes child characterization runner under disposable root', () => {
    const canonicalStorage = path.join(REPO_ROOT, 'storage');
    const preHash = hashDirectory(canonicalStorage);

    const childEnv = {
      PATH: process.env.PATH || '',
      HOME: scratchRoot,
      TMPDIR: scratchRoot,
      NODE_NO_WARNINGS: '1',
    };

    const stdout = execFileSync(
      process.execPath,
      [
        '--experimental-test-module-mocks',
        '--test',
        'child_loader_contract.test.mjs',
      ],
      {
        cwd: scratchRoot,
        encoding: 'utf8',
        env: childEnv,
        timeout: 30000,
      },
    );

    assert.ok(stdout.includes('✔ child 1: selection default2'));
    assert.ok(stdout.includes('✔ child 2: family filter'));
    assert.ok(stdout.includes('✔ child 3: symbol filter'));
    assert.ok(stdout.includes('✔ child 4: timeframe filter'));
    assert.ok(stdout.includes('✔ child 5: swallowed per-symbol failure'));
    assert.ok(stdout.includes('✔ child 6: real validation, session guard rejection, persistence writes, and console filter restore'));
    assert.ok(stdout.includes('✔ child 7: real persistence exception reaches loader catch and next symbol continues'));
    assert.ok(stdout.includes('✔ child 8: explicit symbol takes precedence over a conflicting family filter'));
    assert.ok(stdout.includes('✔ child 9: omitted timeframe uses configured order and historyForce remains supported'));
    assert.ok(stdout.includes('✔ child 10: real mass-backfill dry run plans scratch universe without provider requests'));
    assert.ok(stdout.includes('✔ child 11: real serial mass-backfill command persists and reports fixture records'));
    assert.ok(stdout.includes('✔ child 12: binary-only command retains nested ingestion persistence contract'));
    assert.ok(stdout.includes('✔ child 13: backend historical entry works without CLI interception or console mutation'));
    assert.ok(stdout.includes('✔ child 14: backend backfill helper exposes pagination primitives without deleted CLI wrapper'));
    console.log(stdout.trim());

    const postHash = hashDirectory(canonicalStorage);
    assert.strictEqual(
      postHash,
      preHash,
      'Canonical storage directory content hash must remain identical across child execution',
    );
  });

  // Step 4: Verify zero canonical writes
  await t.test('3. verifies canonical storage and root are completely untouched', () => {
    const canonicalStorage = path.join(REPO_ROOT, 'storage');
    if (fs.existsSync(canonicalStorage)) {
      const gitStatus = execFileSync(
        'git',
        [
          'status',
          '--porcelain',
          'storage/',
        ],
        {
          cwd: REPO_ROOT,
          encoding: 'utf8',
        },
      );
      assert.strictEqual(gitStatus.trim(), '', 'Canonical storage must remain completely unmodified');
    }
  });

  // Step 5: Document Node permission model exact boundary and limitations
  await t.test('4. documents Node permission model exact boundary and fsync limitation', () => {
    const probeScript = `
import fs from 'node:fs';
import assert from 'node:assert';

let writeBlocked = false;
try {
  fs.writeFileSync('${REPO_ROOT}/blocked_canonical_write.tmp', 'test');
} catch (e) {
  writeBlocked = (e.code === 'ERR_ACCESS_DENIED');
}
assert.strictEqual(writeBlocked, true, 'Write outside allowed paths must trigger ERR_ACCESS_DENIED');

let fsyncBlocked = false;
try {
  const fd = fs.openSync('${scratchRoot}/probe_fsync.tmp', 'w');
  fs.fsyncSync(fd);
  fs.closeSync(fd);
} catch (e) {
  fsyncBlocked = e.message.includes('fsync API is disabled when Permission Model is enabled');
}
assert.strictEqual(fsyncBlocked, true, 'fsync must be disabled under Node permission model');

console.log('NODE_PERMISSION_PROBE_CONFIRMED');
`;
    const probePath = path.join(scratchRoot, 'permission_probe.mjs');
    fs.writeFileSync(probePath, probeScript, 'utf8');

    const probeOutput = execFileSync(
      process.execPath,
      [
        '--permission',
        '--allow-fs-read=*',
        `--allow-fs-write=${scratchRoot}/*`,
        'permission_probe.mjs',
      ],
      {
        cwd: scratchRoot,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH || '',
          HOME: scratchRoot,
          TMPDIR: scratchRoot,
          NODE_NO_WARNINGS: '1',
        },
        timeout: 10000,
      },
    );

    assert.ok(
      probeOutput.includes('NODE_PERMISSION_PROBE_CONFIRMED'),
      'Probe output must confirm permission checks and fsync restriction',
    );
  });
});

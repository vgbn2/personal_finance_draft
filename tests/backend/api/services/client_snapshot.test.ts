const { pathToFileURL: __pathToFileURL } = require('node:url');
const test = require('node:test');
const os = require('node:os');
const assert = require('node:assert/strict');
const { createRequire, syncBuiltinESMExports } = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const { writeTsIndex } = require('../../../../backend/data/storage/ts_index_storage.ts');
const {
  buildCachedBias,
  buildClientStatus,
  summarizeBot,
  summarizeData,
  summarizePoller,
} = require('../../../../backend/api/services/client_snapshot.ts');
const childProcess = require('node:child_process') as { spawnSync: (...args: unknown[]) => unknown };

test('client snapshot builders use cached readers and no side-effect primitives', async () => {
  const now = Date.parse('2026-07-24T00:00:00.000Z');
  const source = fs.readFileSync(new URL('../../../../backend/api/services/client_snapshot.ts', __pathToFileURL(__filename).href), 'utf8');
  assert.doesNotMatch(source, /\b(?:spawn|spawnSync|exec|execFile|fetch)\s*\(/);
  assert.doesNotMatch(source, /\b(?:writeFile|appendFile|rename|unlink|mkdir)Sync?\s*\(/);
  assert.doesNotMatch(source, /\b(?:runNodeCli|backendStatus|botCycle|botSell)\s*\(/);

  const snapshots: Record<string, unknown> = {
    'last_fetch.json': {
      mode: 'live', fetched_at: '2026-07-23T23:59:30.000Z',
      sources: [{ family: 'crypto', symbol: 'BTCUSDT', timestamp: '2026-07-23T23:59:00.000Z' }], errors: [],
    },
    'data_quality_report.json': { usable_records: 1, rejected_records: 0, provider_errors: [] },
    'backfill_daemon_status.json': {
      status: 'sleeping', pid: 42, cycle: 3, families: ['crypto'],
      updated_at: '2026-07-23T23:59:30.000Z', next_run_at: '2026-07-24T00:05:00.000Z',
    },
    'run_status.json': {},
    'bot_state.json': {
      config: { enabled: true, liveTrading: false, intervalMinutes: 15, maxPositions: 5 },
      positions: [], cycleHistory: [{ completedAt: '2026-07-23T23:55:00.000Z', dryRun: true, errors: [] }],
      lastCycleAt: '2026-07-23T23:55:00.000Z', lockedAt: null,
    },
  };
  const readJsonSnapshot = (filePath: string) => {
    const value = snapshots[path.basename(filePath)];
    return { available: value !== undefined, value: value ?? null, modified_at: null, error: value === undefined ? 'not_found' : null };
  };

  const mutableFs = fs as unknown as {
    writeFileSync: typeof fs.writeFileSync;
    appendFileSync: typeof fs.appendFileSync;
    renameSync: typeof fs.renameSync;
  };
  const mutableChildProcess = childProcess;
  const originalWrite = mutableFs.writeFileSync;
  const originalAppend = mutableFs.appendFileSync;
  const originalRename = mutableFs.renameSync;
  const originalSpawn = mutableChildProcess.spawnSync;
  const originalFetch = globalThis.fetch;
  const forbidden = () => { throw new Error('side effect attempted'); };
  mutableFs.writeFileSync = forbidden;
  mutableFs.appendFileSync = forbidden;
  mutableFs.renameSync = forbidden;
  mutableChildProcess.spawnSync = forbidden;
  syncBuiltinESMExports();
  globalThis.fetch = forbidden as typeof fetch;
  try {
    const status = buildClientStatus({}, {
      now,
      readJsonSnapshot,
      familyFreshnessThresholdMs: () => 5 * 60 * 1000,
      resolveRuntimePolicy: () => ({ requested_profile: 'private-paper', can_execute: false }),
    });
    assert.equal(status.ok, true);
    assert.equal(status.mode, 'cached_only');
    assert.equal((status.data as Record<string, unknown>).stale, false);
    assert.equal((status.poller as Record<string, unknown>).active, true);
    assert.equal((status.bot as Record<string, unknown>).observation_only, true);
    assert.equal(((status.bot as Record<string, unknown>).last_cycle as Record<string, unknown>).dry_run, true);
    assert.equal(((status.runtime_policy as Record<string, unknown>).value as Record<string, unknown>).can_execute, false);

    const bias = await buildCachedBias({ symbol: 'btcusdt' }, {
      now,
      tsDir: path.join(os.tmpdir(), 'client-snapshot-cache/ts'),
      computeCachedBias: async (symbol: string, options: Record<string, any>) => {
        assert.equal(symbol, 'BTCUSDT');
        assert.equal(options.includeMl, false);
        return {
          symbol, generated_at: '2026-07-24T00:00:00.000Z', data_as_of: '2026-07-23T23:59:00.000Z', stale: false,
          provenance: { source: 'central_host_cached_ts_index', cached_only: true, provider_poll_triggered: false },
          aggregate: { bias: 'long', confidence: 0.4 },
          timeframes: [{ tf: '1h', bars: 100, fresh: true, last_bar_at: '2026-07-23T23:59:00.000Z', bias: 'long', score: 0.4 }],
          ml: null,
        };
      },
    });
    assert.equal(bias.ok, true);
    assert.equal(bias.symbol, 'BTCUSDT');
    assert.equal(bias.available, true);
    assert.equal(bias.stale, false);
    assert.equal(bias.timestamp, '2026-07-23T23:59:00.000Z');
    assert.equal((bias.provenance as Record<string, unknown>).provider_fetch, false);
    assert.equal((bias.provenance as Record<string, unknown>).auto_backfill, false);
  } finally {
    mutableFs.writeFileSync = originalWrite;
    mutableFs.appendFileSync = originalAppend;
    mutableFs.renameSync = originalRename;
    mutableChildProcess.spawnSync = originalSpawn;
    syncBuiltinESMExports();
    globalThis.fetch = originalFetch;
  }
});

test('legacy client status projects raw backfill outcomes to safe fields', () => {
  const payloads = new Map([
    ['poller', { status: 'sleeping', updated_at: '2026-07-27T11:59:00.000Z', last_outcome: { ok: false, error: '401 token=secret-value', nested: { secret: 'secret-value' } } }],
  ]);
  const result = buildClientStatus({}, {
    now: Date.parse('2026-07-27T12:00:00.000Z'),
    paths: { snapshot: 'snapshot', quality: 'quality', poller: 'poller', runStatus: 'run', botState: 'bot' },
    readJsonSnapshot: (filePath: string) => ({ available: payloads.has(filePath), value: payloads.get(filePath) || {}, modified_at: null, error: null }),
    resolveRuntimePolicy: () => null,
  });
  assert.deepEqual((result.poller as Record<string, unknown>).last_outcome, {
    ok: false, symbol: null, family: null, action: null, error_code: 'authentication_failed',
  });
  assert.doesNotMatch(JSON.stringify(result), /secret-value/);
});

test('all source summary builders remain exported', () => {
  assert.equal(typeof summarizeData, 'function');
  assert.equal(typeof summarizePoller, 'function');
  assert.equal(typeof summarizeBot, 'function');
});

test('cached bias snapshot reads actual TS-index data through its backend computation owner', async (t) => {
  const tsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'client-bias-storage-'));
  t.after(() => fs.rmSync(tsDir, { recursive: true, force: true }));
  const now = Date.parse('2026-07-24T12:00:00.000Z');
  const hour = 60 * 60 * 1000;
  writeTsIndex(tsDir, {
    sources: Array.from({ length: 100 }, (_, index) => ({
      symbol: 'BTCUSDT',
      family: 'crypto',
      provider: 'fixture',
      timeframe: '1h',
      timestamp: new Date(now - (100 - index) * hour).toISOString(),
      open: 100 + index,
      high: 102 + index,
      low: 99 + index,
      close: 101 + index,
      volume: 1000,
    })),
  });

  const result = await buildCachedBias({ symbol: 'btcusdt' }, { now, tsDir });
  assert.equal(result.ok, true);
  assert.equal(result.symbol, 'BTCUSDT');
  assert.equal(result.available, true);
  assert.equal(result.stale, true, 'missing required timeframes must remain stale');
  assert.equal(result.timestamp, new Date(now - hour).toISOString());
  assert.equal(result.ml, null);
  assert.equal((result.provenance as Record<string, unknown>).provider_fetch, false);
  const timeframes = result.timeframes as Array<Record<string, unknown>>;
  assert.equal(timeframes.find((entry) => entry.tf === '1h')?.bars, 100);
  assert.equal(timeframes.find((entry) => entry.tf === '1h')?.fresh, true);
});

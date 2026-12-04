const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runBackfillCycle, createPollPacer, decideAction, groupIntoLanes, configuredRollupTargets, makeRealRollup, utcDayFloor,
  runBackfillDaemonLifecycle, stopBackfillDaemon, writeBackfillDaemonStatus } = require('../../../../frontend/cli/commands/data/backfill_daemon.ts');
const { readCoverage } = require('../../../../backend/data/storage/coverage.ts');
const { readTsIndex, writeTsIndex } = require('../../../../backend/data/storage/ts_index_storage.ts');

type AnyRecord = Record<string, any>;
type TsIndexInputRecord = AnyRecord;

function withTempDir(fn: (directory: string) => Promise<void>): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'finance-backfill-cycle-'));
  return fn(directory).finally(() => fs.rmSync(directory, { recursive: true, force: true }));
}

test('cycle deep-fetches missing bars, rolls up, and records results without provider wiring', async () => withTempDir(async (tsDir) => {
  const now = Date.UTC(2026, 5, 12, 14);
  const calls: string[] = [];
  const records: TsIndexInputRecord[] = Array.from({ length: 30 }, (_, index) => ({
    symbol: 'BTCUSDT', timeframe: '1m', timestamp: new Date(now - (29 - index) * 60_000).toISOString(),
    open: 100, high: 101, low: 99, close: 100, volume: 1, provider: 'fixture', family: 'crypto',
  }));
  const summary = await runBackfillCycle({
    tsDir,
    now,
    jobs: [{ symbol: 'BTCUSDT', family: 'crypto', baseTf: '1m', timeframes: ['5m'] }],
    parallelLanes: false,
    pollPacer: createPollPacer({ gapMs: 0, warmupJobs: 0, jitterMs: 0, resourceProbe: () => ({ load_ratio: 0, memory_ratio: 0 }) }),
    execute: async (_job: AnyRecord, action: string, days: number) => {
      calls.push(`${action}:${days}`);
      writeTsIndex(tsDir, { sources: records });
      return { ok: true };
    },
    rollup: () => ({ ok: true, derived: { '5m': 6 } }),
  });
  assert.deepEqual(calls, ['deep:5650']);
  assert.equal(readCoverage(tsDir, 'BTCUSDT', '1m', now).count, 30);
  assert.equal(summary.scanned, 1);
  assert.equal(summary.deep, 1);
  assert.equal(summary.rolled_up, 1);
  assert.equal(summary.derived_targets, 1);
  assert.equal(summary.errors, 0);
  assert.equal(summary.polls_started, 1);
}));

test('fresh cached base skips provider execution but repairs missing derived coverage', async () => withTempDir(async (tsDir) => {
  const now = Date.UTC(2026, 5, 12, 14);
  const records: TsIndexInputRecord[] = Array.from({ length: 30 }, (_, index) => ({
    symbol: 'BTCUSDT', timeframe: '1m', timestamp: new Date(now - (29 - index) * 60_000).toISOString(),
    open: 100, high: 101, low: 99, close: 100, volume: 1, provider: 'fixture', family: 'crypto',
  }));
  writeTsIndex(tsDir, { sources: records });
  let fetched = false;
  let repaired = 0;
  const summary = await runBackfillCycle({
    tsDir, now, parallelLanes: false,
    jobs: [{ symbol: 'BTCUSDT', family: 'crypto', baseTf: '1m', timeframes: ['5m'] }],
    execute: async () => { fetched = true; return { ok: true }; },
    rollup: () => { repaired += 1; return { ok: true, derived: { '5m': 6 } }; },
  });
  assert.equal(fetched, false);
  assert.equal(repaired, 1);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.polls_started, 0);
}));

test('action gates and provider lanes retain bounded concurrency', () => {
  assert.equal(decideAction({ reason: 'missing', fresh: false }), 'deep');
  assert.equal(decideAction({ reason: 'stale', fresh: false }), 'incremental');
  assert.equal(decideAction({ reason: 'fresh', fresh: true }), 'skip');
  const lane = groupIntoLanes(Array.from({ length: 5 }, (_, i) => ({ symbol: `C${i}`, family: 'crypto', baseTf: '1m' })), 9)[0]!;
  assert.equal(lane.lane, 'binance');
  assert.equal(lane.concurrency, 3);
});

test('default rollup targets match the existing timeframe order and custom targets stay narrow', () => {
  assert.deepEqual(configuredRollupTargets({ symbol: 'BTCUSDT', family: 'crypto', baseTf: '1m' }), ['5m', '15m', '30m', '1h', '4h', '1d', '1w', '1mo']);
  assert.deepEqual(configuredRollupTargets({ symbol: 'SPX', family: 'indices', baseTf: '5m', timeframes: ['1d', '1w', 'bogus', '5m'] }), ['1d', '1w']);
});

test('stress cycle respects provider lane caps and reports every job once', async () => withTempDir(async (tsDir) => {
  const jobs = Array.from({ length: 120 }, (_, i) => ({ symbol: `C${i}`, family: 'crypto', baseTf: '1m' }));
  let active = 0;
  let peak = 0;
  const outcomes = new Map<string, number>();
  const summary = await runBackfillCycle({
    tsDir,
    jobs,
    pollPacer: createPollPacer({ gapMs: 0, warmupJobs: 0, jitterMs: 0, resourceProbe: () => ({ load_ratio: 0, memory_ratio: 0 }) }),
    execute: async (job: AnyRecord) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => setImmediate(resolve));
      active -= 1;
      outcomes.set(job.symbol, (outcomes.get(job.symbol) || 0) + 1);
      return { ok: true };
    },
    rollup: () => ({ ok: true }),
    freshness: () => ({ fresh: false, reason: 'missing' }),
    onJobDone: (job: AnyRecord) => outcomes.set(job.symbol, (outcomes.get(job.symbol) || 0) + 1),
  });
  assert.equal(summary.scanned, jobs.length);
  assert.equal(summary.deep, jobs.length);
  assert.equal(peak, 3);
  assert.equal(outcomes.size, jobs.length);
  assert.ok([...outcomes.values()].every((count) => count === 2));
}));

test('rejects path-like job identity before storage or injected executors run', async () => withTempDir(async (tsDir) => {
  let called = false;
  await assert.rejects(() => runBackfillCycle({
    tsDir,
    jobs: [{ symbol: '../outside', family: 'crypto', baseTf: '1m' }],
    execute: async () => { called = true; return { ok: true }; },
    rollup: () => ({ ok: true }),
  }), /invalid backfill job identity/);
  assert.equal(called, false);
  assert.equal(fs.readdirSync(tsDir).length, 0);
}));

test('force-deep overrides fresh coverage and thrown executor values are surfaced', async () => withTempDir(async (tsDir) => {
  let mode = '';
  const summary = await runBackfillCycle({
    tsDir,
    jobs: [{ symbol: 'SPX', family: 'indices', baseTf: '5m' }],
    forceDeep: true,
    parallelLanes: false,
    freshness: () => ({ fresh: true, reason: 'fresh' }),
    pollPacer: createPollPacer({ gapMs: 0, warmupJobs: 0, jitterMs: 0, resourceProbe: () => ({ load_ratio: 0, memory_ratio: 0 }) }),
    execute: async (_job: AnyRecord, action: string) => { mode = action; throw 'executor failed'; },
    rollup: () => ({ ok: true }),
  });
  assert.equal(mode, 'deep');
  assert.equal(summary.deep, 0);
  assert.equal(summary.errors, 1);
  assert.equal(summary.failures[0]?.error, 'executor failed');
}));

test('real rollup deep reads full base while incremental reads bounded window with matching bars', async () => withTempDir(async (left) => withTempDir(async (right) => {
  const now = Date.now();
  const start = utcDayFloor(now - 12 * 86_400_000);
  const sources: TsIndexInputRecord[] = Array.from({ length: 12 * 1440 }, (_, index) => {
    const close = 100 + (index % 50);
    return {
      symbol: 'BTCUSDT', family: 'crypto', provider: 'fixture', timeframe: '1m',
      timestamp: new Date(start + index * 60_000).toISOString(),
      open: close, high: close + 1, low: close - 1, close: close + 0.5, volume: 2,
    };
  });
  writeTsIndex(left, { sources });
  writeTsIndex(right, { sources });
  const targets = ['5m', '15m', '1h', '1d'];
  const job = { symbol: 'BTCUSDT', family: 'crypto', baseTf: '1m', timeframes: targets };
  const full = makeRealRollup(left, 7)(job, 'deep');
  const incremental = makeRealRollup(right, 7)(job, 'incremental');
  assert.equal(full.source_bars, 12 * 1440);
  assert.ok(incremental.source_bars < full.source_bars);
  assert.ok(incremental.source_bars <= 9 * 1440);
  for (const timeframe of targets) {
    const allBars = (readTsIndex(left, 'BTCUSDT', timeframe) || []) as AnyRecord[];
    const windowBars = (readTsIndex(right, 'BTCUSDT', timeframe) || []) as AnyRecord[];
    const byTime = new Map(allBars.map((bar: AnyRecord) => [bar.timestamp, bar]));
    for (const bar of windowBars) {
      const expected = byTime.get(bar.timestamp)!;
      assert.ok(expected, `${timeframe} incremental bar exists in full rollup: ${bar.timestamp}`);
      assert.deepEqual(
        [bar.open, bar.high, bar.low, bar.close, bar.volume],
        [expected.open, expected.high, expected.low, expected.close, expected.volume],
        `${timeframe} bar at ${bar.timestamp} matches full rollup`,
      );
    }
    const windowStart = utcDayFloor(Date.now() - 8 * 86_400_000);
    assert.equal(
      windowBars.length,
      allBars.filter((bar: AnyRecord) => Date.parse(bar.timestamp) >= windowStart).length,
      `${timeframe} incremental window is complete`,
    );
  }
})));

test('weekly and monthly targets rebuild from the full daily bin', async () => withTempDir(async (tsDir) => {
  const start = utcDayFloor(Date.now() - 75 * 86_400_000);
  const sources: TsIndexInputRecord[] = Array.from({ length: 75 }, (_, index) => {
    const close = 200 + index;
    return {
      symbol: 'BTCUSDT', family: 'crypto', provider: 'fixture', timeframe: '1d',
      timestamp: new Date(start + index * 86_400_000).toISOString(),
      open: close, high: close + 2, low: close - 2, close: close + 1, volume: 10,
    };
  });
  writeTsIndex(tsDir, { sources });
  const result = makeRealRollup(tsDir, 7)({
    symbol: 'BTCUSDT', family: 'crypto', baseTf: '1d', timeframes: ['1w', '1mo'],
  }, 'incremental');
  assert.equal(result.source_bars, 0);
  for (const timeframe of ['1w', '1mo']) {
    const bars = readTsIndex(tsDir, 'BTCUSDT', timeframe) || [];
    assert.ok(bars.length > 0, `${timeframe} rebuilt`);
    const expectedVolume = sources.filter((source) => {
      const barTime = Date.parse(source.timestamp);
      const lastTime = Date.parse(bars.at(-1)!.timestamp);
      return barTime >= lastTime && barTime < lastTime + (timeframe === '1w' ? 7 : 30) * 86_400_000;
    }).reduce((sum, source) => sum + Number(source.volume), 0);
    assert.equal(bars.at(-1)?.close, sources.filter((source) => Date.parse(source.timestamp) < Date.parse(bars.at(-1)!.timestamp) + (timeframe === '1w' ? 7 : 30) * 86_400_000).at(-1)?.close);
    assert.equal(bars.at(-1)?.volume, expectedVolume);
  }
}));

test('daemon lifecycle owns lock, throttles status, completes once, and reports stop state', async () => withTempDir(async (directory) => {
  const statusPath = path.join(directory, 'daemon.json');
  const lockPath = path.join(directory, 'daemon.lock');
  assert.equal(writeBackfillDaemonStatus({ status: 'running' }, { path: statusPath, nowMs: 10_000 }), true);
  assert.equal(writeBackfillDaemonStatus({ status: 'updated' }, { path: statusPath, nowMs: 12_000 }), false);
  const written: Array<{ status?: unknown; state?: unknown }> = [];
  const summary = { cycle: 1, scanned: 1, deep: 1, incremental: 0, skipped: 0, rolled_up: 1, derived_targets: 1, rollup_errors: 0, errors: 0, failures: [] };
  const result = await runBackfillDaemonLifecycle({
    once: true,
    lockPath,
    cycle: async (_cycle: number, hooks: AnyRecord) => {
      hooks.onJobsReady(1);
      hooks.onPollStart({ symbol: 'SPX', family: 'indices', baseTf: '5m' }, { lane: 'yahoo', started: 1, wait_ms: 0, gap_ms: 500, pressured: false });
      hooks.onJobDone({ symbol: 'SPX', family: 'indices', baseTf: '5m' }, 'ok');
      return summary;
    },
    writeStatus: (state: AnyRecord) => { written.push(state); return true; },
    writeHeartbeat: (state: AnyRecord) => { written.push(state); return true; },
    pid: 999,
  });
  assert.equal(result.ok, true);
  assert.equal(result.stopped, false);
  assert.equal(fs.existsSync(lockPath), false);
  assert.equal(written.some((state) => state.status === 'idle'), true);
  assert.equal(written.some((state) => state.state === 'healthy'), true);

  const signals: Array<number | NodeJS.Signals> = [];
  let stopStatus: Record<string, unknown> = {};
  const stopped = stopBackfillDaemon({
    statusPath,
    readFile: () => JSON.stringify({ pid: 123 }),
    kill: (_pid: number, signal: number | NodeJS.Signals) => { signals.push(signal); },
    now: () => 0,
    writeStatus: (state: AnyRecord) => { stopStatus = state; return true; },
  });
  assert.deepEqual(signals, [0, 'SIGTERM']);
  assert.equal(stopped.ok, true);
  assert.equal(stopStatus.status, 'stopped');
  assert.equal(stopStatus.stopped_by, 'stop-backfill-daemon');
}));

test('daemon signal interrupts interval sleep and status includes source progress fields', async () => {
  let signal: (() => void) | undefined;
  const writes: Array<Record<string, unknown>> = [];
  let cycles = 0;
  let sleepCalls = 0;
  const result = await runBackfillDaemonLifecycle({
    intervalMs: 60_000,
    acquireLock: () => ({ path: '/tmp/backfill-test.lock', token: 'owned', acquired_at_ms: 0 }),
    releaseLock: () => true,
    addSignalListener: (_name: string, listener: () => void) => { signal = listener; },
    removeSignalListener: () => {},
    writeStatus: (status: AnyRecord) => { writes.push(status); return true; },
    writeHeartbeat: () => true,
    sleep: async () => { sleepCalls++; signal?.(); },
    cycle: async (_cycle: number, hooks: AnyRecord) => {
      cycles++;
      hooks.onJobsReady(3);
      hooks.onPollStart({ symbol: 'SPX', family: 'indices', baseTf: '5m' }, { lane: 'yahoo', started: 2, wait_ms: 7, gap_ms: 500, pressured: true });
      hooks.onJobDone({ symbol: 'SPX', family: 'indices', baseTf: '5m' }, 'failed');
      return { cycle: 1, scanned: 3, deep: 1, incremental: 1, skipped: 1, rolled_up: 2, derived_targets: 4, rollup_errors: 1, errors: 1, failures: [] };
    },
  });
  assert.equal(cycles, 1);
  assert.equal(sleepCalls, 1);
  assert.equal(result.stopped, true);
  const running = writes.find((status) => status.status === 'running')!;
  assert.equal(running.total_jobs, 3);
  assert.equal(running.polls_started, 2);
  assert.equal(running.last_poll_lane, 'yahoo');
  assert.equal(running.last_poll_wait_ms, 7);
  assert.deepEqual(running.last_outcome, { ok: false, symbol: 'SPX', family: 'indices', action: 'failed', error_code: 'failed' });
  assert.equal(writes.at(-1)?.status, 'stopped');
});

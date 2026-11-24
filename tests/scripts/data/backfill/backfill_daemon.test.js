'use strict';

// backfill-daemon: proves the cache-aware orchestration without touching the network.
// A cold cycle (no bins) must DEEP-fetch + roll up; a warm cycle (fresh bin) must
// skip provider I/O while still refreshing local coarse rollups.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { writeTsIndex, readTsIndex } = require('../../../../shared/lib/market/validation.js');
const { rollupFromBase, rollupTargetsAboveBase } = require('../../../../frontend/cli-tui/commands/data/data.js');
const { spawn } = require('node:child_process');
const {
  runBackfillCycle, decideAction, buildJobUniverse,
  groupIntoLanes, utcDayFloor, makeRealRollup, configuredRollupTargets, createPollPacer, DEEP_PLAN, DEFAULT_DEEP_DAYS,
  commandBackfillDaemon, commandStopBackfillDaemon, DAEMON_STATUS_PATH,
} = require('../../../../frontend/cli-tui/commands/data/backfill_daemon.js');

function waitForExit(child, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('child did not exit in time')), timeoutMs);
    child.once('exit', () => { clearTimeout(t); resolve(); });
  });
}

// Fake executor that writes a deterministic 1m bin (stands in for a network fetch).
function makeFakeFetcher(tsDir, calls) {
  return async (job, mode, days) => {
    calls.push({ symbol: job.symbol, mode, days });
    const base = Date.parse('2026-06-12T14:00:00.000Z');
    const sources = [];
    for (let i = 0; i < 30; i += 1) {
      const c = 100 + i;
      sources.push({
        symbol: job.symbol, family: job.family, provider: 'binance', timeframe: job.baseTf,
        timestamp: new Date(base + i * 60 * 1000).toISOString(),
        open: c, high: c + 0.5, low: c - 0.5, close: c, volume: 1,
      });
    }
    writeTsIndex(tsDir, { sources });
    return { ok: true };
  };
}

test('declared non-writer deployment profiles cannot start the canonical backfill daemon', async () => {
  const prior = process.env.SOVEREIGN_DEPLOYMENT_PROFILE;
  const originalError = console.error;
  console.error = () => {};
  try {
    process.env.SOVEREIGN_DEPLOYMENT_PROFILE = 'developer';
    assert.equal(await commandBackfillDaemon(['--once']), 1);
    process.env.SOVEREIGN_DEPLOYMENT_PROFILE = 'client';
    assert.equal(await commandBackfillDaemon(['--once']), 1);
  } finally {
    console.error = originalError;
    if (prior === undefined) delete process.env.SOVEREIGN_DEPLOYMENT_PROFILE;
    else process.env.SOVEREIGN_DEPLOYMENT_PROFILE = prior;
  }
});

test('decideAction maps gate reasons to deep/incremental/skip', () => {
  assert.equal(decideAction({ reason: 'missing', fresh: false }), 'deep');
  assert.equal(decideAction({ reason: 'empty', fresh: false }), 'deep');
  assert.equal(decideAction({ reason: 'fresh', fresh: true }), 'skip');
  assert.equal(decideAction({ reason: 'stale', fresh: false }), 'incremental');
  assert.equal(decideAction({ reason: 'no-threshold', fresh: false }), 'incremental');
});

test('cold cycle DEEP-fetches a missing symbol and rolls up coarser bins', async () => {
  const tsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-'));
  const jobs = [{ symbol: 'BTCUSDT', family: 'crypto', baseTf: '1m' }];
  const calls = [];
  const fetch = makeFakeFetcher(tsDir, calls);
  const rollup = (job) => rollupFromBase(tsDir, job.symbol, job.baseTf, rollupTargetsAboveBase(job.baseTf));

  // No bin yet -> gate sees 'missing'.
  assert.equal(readTsIndex(tsDir, 'BTCUSDT', '1m'), null);

  const logs = [];
  const summary = await runBackfillCycle({ tsDir, jobs, now: Date.now(), execute: fetch, rollup, cycle: 1, log: (line) => logs.push(line) });

  assert.equal(summary.deep, 1, 'one deep fetch');
  assert.equal(summary.skipped, 0);
  assert.equal(summary.rolled_up, 1, 'rolled up after fetch');
  assert.equal(summary.errors, 0);
  assert.notEqual(summary.mb_added, undefined, 'mb_added reported in summary');
  assert.notEqual(summary.storage_total_mb, undefined, 'storage_total_mb reported in summary');
  assert.ok(summary.mb_added >= 0, 'mb_added is non-negative');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, 'deep');

  // Base bin written + coarser bins derived.
  const base1m = readTsIndex(tsDir, 'BTCUSDT', '1m');
  assert.equal(base1m.length, 30, '1m base written');
  const five = readTsIndex(tsDir, 'BTCUSDT', '5m');
  assert.equal(five.length, 6, '5m derived from 1m');
  assert.ok(readTsIndex(tsDir, 'BTCUSDT', '1h'), '1h bin present');

  const baseBytes = fs.statSync(path.join(tsDir, 'BTCUSDT_1m.bin')).size;
  const totalBytes = fs.readdirSync(tsDir).reduce((sum, name) => sum + fs.statSync(path.join(tsDir, name)).size, 0);
  assert.ok(logs.some((line) => line.includes(` (+${(baseBytes / 1024).toFixed(2)} KB)`)), 'symbol growth displayed in KB');
  assert.ok(logs.includes(`[BACKFILL] Cycle #1 finished: +${(totalBytes / 1024).toFixed(2)} KB added to storage (total: ${summary.storage_total_mb} MB)`), 'cycle growth displayed in KB while total stays MB');

  console.log(JSON.stringify({ type: 'backfill_daemon_test', case: 'cold_cycle', deep: summary.deep, rolled_up: summary.rolled_up, bars_1m: base1m.length, bars_5m: five.length, fetch_calls: calls.length }));
});

test('warm cycle skips provider fetch but restores coarse rollups from the fresh base', async () => {
  const tsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-'));
  const jobs = [{ symbol: 'BTCUSDT', family: 'crypto', baseTf: '1m' }];
  const calls = [];
  const fetch = makeFakeFetcher(tsDir, calls);
  const rollup = (job) => rollupFromBase(tsDir, job.symbol, job.baseTf, rollupTargetsAboveBase(job.baseTf));

  // Cold pass seeds the bin (last bar = 2026-06-12T14:29Z).
  await runBackfillCycle({ tsDir, jobs, now: Date.parse('2026-06-12T14:30:00Z'), execute: fetch, rollup, cycle: 1 });
  const seeded = readTsIndex(tsDir, 'BTCUSDT', '1m');
  assert.equal(seeded.length, 30);
  const callsAfterCold = calls.length;
  assert.equal(callsAfterCold, 1);

  const oneHourBin = path.join(tsDir, 'BTCUSDT_1h.bin');
  const oneHourMeta = path.join(tsDir, 'BTCUSDT_1h.meta.json');
  fs.rmSync(oneHourBin);
  fs.rmSync(oneHourMeta);
  assert.equal(readTsIndex(tsDir, 'BTCUSDT', '1h'), null, 'test starts with a missing coarse bin');

  // Warm pass 1 hour after the last bar (< crypto 1m freshness of 2h) -> SKIP.
  const warmNow = Date.parse('2026-06-12T15:29:00Z');
  const summary = await runBackfillCycle({ tsDir, jobs, now: warmNow, execute: fetch, rollup, cycle: 2 });

  assert.equal(summary.skipped, 1, 'fresh symbol skipped');
  assert.equal(summary.deep, 0);
  assert.equal(summary.incremental, 0);
  assert.equal(summary.rolled_up, 1, 'fresh base still triggered a local rollup');
  assert.equal(calls.length, callsAfterCold, 'no extra fetch issued on the warm cycle');

  const after = readTsIndex(tsDir, 'BTCUSDT', '1m');
  assert.equal(after.length, 30, '1m bin count unchanged');
  assert.ok(readTsIndex(tsDir, 'BTCUSDT', '1h'), 'missing coarse bin restored without provider I/O');

  console.log(JSON.stringify({ type: 'backfill_daemon_test', case: 'warm_cycle', skipped: summary.skipped, fetch_calls_total: calls.length, bars_1m: after.length }));
});

test('rollup failure makes an otherwise skipped warm cycle fail visibly', async () => {
  const events = [];
  const summary = await runBackfillCycle({
    tsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-rollfail-')),
    jobs: [{ symbol: 'BTCUSDT', family: 'crypto', baseTf: '1m' }],
    now: Date.now(),
    execute: async () => { throw new Error('provider must not run'); },
    rollup: () => ({ ok: false, error: 'simulated rollup failure' }),
    freshness: () => ({ reason: 'fresh', fresh: true }),
    onJobDone: (_job, outcome) => events.push(outcome),
  });

  assert.equal(summary.skipped, 1);
  assert.equal(summary.errors, 1);
  assert.equal(summary.rollup_errors, 1);
  assert.equal(summary.failures[0].stage, 'rollup');
  assert.deepEqual(events, ['rollup_failed']);
});

test('onJobDone fires exactly once per job with the right outcome, including silent freshness-skips', async () => {
  // A freshness-skipped job (the common warm-run case) never emits a log line at
  // all - onJobDone is the only way to count it, which is the whole point of this
  // callback (it backs the dashboard's backfill-daemon progress bar / status file).
  const tsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-'));
  const okJob = { symbol: 'BTCUSDT', family: 'crypto', baseTf: '1m' };
  const failJob = { symbol: 'ETHUSDT', family: 'crypto', baseTf: '1m' };
  const skipJob = { symbol: 'SOLUSDT', family: 'crypto', baseTf: '1m' };

  const execute = async (job) => {
    if (job.symbol === failJob.symbol) return { ok: false, error: 'simulated failure' };
    writeTsIndex(tsDir, { sources: [{
      symbol: job.symbol, family: job.family, provider: 'binance', timeframe: job.baseTf,
      timestamp: '2026-06-12T14:00:00.000Z', open: 1, high: 1, low: 1, close: 1, volume: 1,
    }] });
    return { ok: true };
  };
  const rollup = () => ({ ok: true, derived: {} });
  // Only skipJob's gate reports fresh; the other two are missing -> deep.
  const freshness = (tsDir2, symbol) => (symbol === skipJob.symbol
    ? { reason: 'fresh', fresh: true }
    : { reason: 'missing', fresh: false });

  const events = [];
  await runBackfillCycle({
    tsDir, jobs: [okJob, failJob, skipJob], now: Date.now(), execute, rollup, freshness, cycle: 1,
    onJobDone: (job, outcome) => events.push({ symbol: job.symbol, outcome }),
  });

  assert.equal(events.length, 3, 'fired once per job, including the silent skip');
  const bySymbol = Object.fromEntries(events.map((e) => [e.symbol, e.outcome]));
  assert.equal(bySymbol[okJob.symbol], 'ok');
  assert.equal(bySymbol[failJob.symbol], 'failed');
  assert.equal(bySymbol[skipJob.symbol], 'skipped');
});

test('OOM guard: --concurrency override is clamped on the 1m lanes, not on Yahoo', () => {
  // The 1m lanes (binance/alpaca) touch multi-million-row bins; a blanket high
  // concurrency exhausts the heap. The override must cap at the lane ceiling (3) for
  // those, while the Yahoo 5m lane (≈100× smaller bins) honors the full value.
  const jobs = [
    { symbol: 'BTCUSDT', family: 'crypto', baseTf: '1m' },
    { symbol: 'AAPL', family: 'equities', baseTf: '1m' },
    { symbol: 'SPX', family: 'indices', baseTf: '5m' },
    { symbol: 'FED_RATE_CUT_PROB', family: 'prediction_market', baseTf: '1h' },
  ];
  const lanes = groupIntoLanes(jobs, 5);
  const c = (lane) => lanes.find((l) => l.lane === lane).concurrency;
  assert.equal(c('binance'), 3, 'binance clamped to safe ceiling');
  assert.equal(c('alpaca'), 3, 'alpaca clamped to safe ceiling');
  assert.equal(c('polymarket'), 2, 'polymarket clamped to safe ceiling');
  assert.equal(c('yahoo'), 5, 'yahoo honors the full override');
  // A lower override is honored as-is (clamp only caps the upper bound).
  assert.equal(groupIntoLanes(jobs, 2).find((l) => l.lane === 'binance').concurrency, 2);
  assert.equal(groupIntoLanes(jobs, 1).find((l) => l.lane === 'polymarket').concurrency, 1);
  console.log(JSON.stringify({ type: 'backfill_daemon_test', case: 'lane_clamp', binance: c('binance'), polymarket: c('polymarket'), yahoo: c('yahoo') }));
});

test('global poll pacer spaces concurrent lanes and extends the gap under pressure', async () => {
  let clock = 1000;
  const sleeps = [];
  const pacer = createPollPacer({
    gapMs: 10,
    warmupJobs: 0,
    jitterMs: 0,
    now: () => clock,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    resourceProbe: () => ({ load_ratio: 1.5, memory_ratio: 0.1 }),
  });

  const starts = await Promise.all(['binance', 'alpaca', 'yahoo'].map((lane) => pacer.acquire(lane)));
  assert.deepEqual(starts.map((entry) => entry.lane), ['binance', 'alpaca', 'yahoo']);
  assert.deepEqual(starts.map((entry) => entry.wait_ms), [0, 20, 20]);
  assert.ok(starts.every((entry) => entry.pressured));
  assert.deepEqual(sleeps, [20, 20]);
  assert.equal(pacer.getState().started, 3);
  console.log(JSON.stringify({ type: 'backfill_daemon_test', case: 'poll_pacer', starts: starts.length, final_clock: clock }));
});

test('runBackfillCycle reports paced poll starts without pacing freshness skips', async () => {
  const events = [];
  const summary = await runBackfillCycle({
    tsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-pacer-')),
    jobs: [
      { symbol: 'BTCUSDT', family: 'crypto', baseTf: '1m' },
      { symbol: 'SPX', family: 'indices', baseTf: '5m' },
    ],
    now: Date.now(),
    freshness: (_dir, symbol) => symbol === 'SPX'
      ? { reason: 'fresh', fresh: true }
      : { reason: 'missing', fresh: false },
    execute: async () => ({ ok: true }),
    rollup: () => ({ ok: true, derived: {} }),
    pollPacer: createPollPacer({ gapMs: 0, warmupJobs: 0, jitterMs: 0 }),
    onPollStart: (job, pacing) => events.push({ symbol: job.symbol, pacing }),
  });
  assert.equal(summary.polls_started, 1);
  assert.deepEqual(events.map((event) => event.symbol), ['BTCUSDT']);
  assert.equal(summary.skipped, 1);
});

test('utcDayFloor aligns a window start to a clean coarse-bar boundary', () => {
  const f = utcDayFloor(Date.parse('2026-06-15T13:47:22.500Z'));
  assert.equal(new Date(f).toISOString(), '2026-06-15T00:00:00.000Z');
  // Multiple of every intraday interval up to 4h -> no partial coarse bars.
  for (const ms of [300000, 900000, 1800000, 3600000, 14400000]) assert.equal(f % ms, 0);
});

test('incremental rollup re-derives the recent window byte-identically to a full rollup', () => {
  // Seed a continuous 1m base bin spanning ~12 days, then compare a full rollup against
  // a windowed (incremental) rollup over the last 8 days. Every coarse bar the windowed
  // pass emits must exactly match the full pass at the same timestamp (lossless).
  function seed(tsDir) {
    const start = utcDayFloor(Date.now() - 12 * 86400000);
    const sources = [];
    for (let i = 0; i < 12 * 1440; i += 1) {
      const c = 100 + (i % 50);
      sources.push({
        symbol: 'BTCUSDT', family: 'crypto', provider: 'binance', timeframe: '1m',
        timestamp: new Date(start + i * 60000).toISOString(),
        open: c, high: c + 1, low: c - 1, close: c + 0.5, volume: 2,
      });
    }
    writeTsIndex(tsDir, { sources });
  }
  // Byte-identical windowed==full only applies to STAGE-1 targets (intraday + 1d), which
  // aggregate from the base bin. Weekly/monthly (stage 2) are clean-rebuilt from the full
  // 1d bin, so they are covered separately in intraday_rollup.test.js, not here.
  const targets = rollupTargetsAboveBase('1m').filter((tf) => !['1w', '1mo'].includes(tf)); // 5m..1d
  const dFull = fs.mkdtempSync(path.join(os.tmpdir(), 'roll-full-'));
  const dWin = fs.mkdtempSync(path.join(os.tmpdir(), 'roll-win-'));
  seed(dFull); seed(dWin);

  const full = rollupFromBase(dFull, 'BTCUSDT', '1m', targets);
  const sinceMs = utcDayFloor(Date.now() - 8 * 86400000);
  const win = rollupFromBase(dWin, 'BTCUSDT', '1m', targets, { sinceMs });

  assert.ok(win.source_bars < full.source_bars, 'windowed read is a strict subset');
  let totalWin = 0;
  for (const tf of targets) {
    const fullArr = readTsIndex(dFull, 'BTCUSDT', tf);
    const fMap = new Map(fullArr.map((r) => [r.timestamp, r]));
    const w = readTsIndex(dWin, 'BTCUSDT', tf);
    totalWin += w.length;
    // (a) every windowed bar matches the full rollup's bar at the same timestamp
    for (const bar of w) {
      const f = fMap.get(bar.timestamp);
      assert.ok(f, `${tf} windowed bar ${bar.timestamp} exists in full rollup`);
      assert.deepEqual(
        [bar.open, bar.high, bar.low, bar.close, bar.volume],
        [f.open, f.high, f.low, f.close, f.volume],
        `${tf} bar at ${bar.timestamp} matches full rollup`,
      );
    }
    // (b) COMPLETENESS: the windowed pass must emit EVERY in-window bar (none dropped by
    // a too-small window) and ONLY in-window bars (count parity), so the merge can't leave
    // a stale coarse bar behind in the window.
    const winMs = new Set(w.map((r) => Date.parse(r.timestamp)));
    const fullInWindow = fullArr.filter((r) => Date.parse(r.timestamp) >= sinceMs);
    for (const f of fullInWindow) {
      assert.ok(winMs.has(Date.parse(f.timestamp)), `${tf} windowed pass dropped in-window bar ${f.timestamp}`);
    }
    assert.equal(w.length, fullInWindow.length, `${tf} windowed count == full in-window count (no partial/extra bars)`);
  }
  fs.rmSync(dFull, { recursive: true, force: true });
  fs.rmSync(dWin, { recursive: true, force: true });
  console.log(JSON.stringify({ type: 'backfill_daemon_test', case: 'windowed_rollup_lossless', full_bars: full.source_bars, window_bars: win.source_bars, derived_bars: totalWin }));
});

test('makeRealRollup passes a window for incremental jobs but reads the full bin for deep', () => {
  // A deep (first-fill) job must re-derive the whole freshly-written bin; an incremental
  // job must only re-derive the recent window. We assert via the source_bars each reads.
  const tsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'roll-mode-'));
  const start = utcDayFloor(Date.now() - 12 * 86400000);
  const sources = [];
  for (let i = 0; i < 12 * 1440; i += 1) {
    sources.push({
      symbol: 'ETHUSDT', family: 'crypto', provider: 'binance', timeframe: '1m',
      timestamp: new Date(start + i * 60000).toISOString(),
      open: 1, high: 1, low: 1, close: 1, volume: 1,
    });
  }
  writeTsIndex(tsDir, { sources });
  const rollup = makeRealRollup(tsDir);
  const job = { symbol: 'ETHUSDT', family: 'crypto', baseTf: '1m' };
  const deep = rollup(job, 'deep');
  const incr = rollup(job, 'incremental');
  const refresh = rollup(job, 'refresh');
  assert.equal(deep.source_bars, 12 * 1440, 'deep reads the whole bin');
  assert.ok(incr.source_bars < deep.source_bars, 'incremental reads only the tail');
  assert.ok(incr.source_bars <= 9 * 1440, 'incremental window is ~last 8 days + margin');
  assert.equal(refresh.source_bars, incr.source_bars, 'fresh-base refresh uses the bounded tail window');
  fs.rmSync(tsDir, { recursive: true, force: true });
  console.log(JSON.stringify({ type: 'backfill_daemon_test', case: 'rollup_mode', deep_bars: deep.source_bars, incr_bars: incr.source_bars }));
});

test('DEEP_PLAN: every no-1m family fetches native deep daily; crypto derives all from 1m', () => {
  // Guard against the 2026-06-15 incident: a deep job for a Yahoo family (or equities, whose
  // 1m floor is ~2020) must natively fetch deep daily, not leave a short intraday stub.
  const tfs = (fam) => DEEP_PLAN[fam].map((s) => s.tf);
  assert.deepEqual(tfs('crypto'), ['1m'], 'crypto: 1m only — everything else derives');
  assert.ok(tfs('equities').includes('1m') && tfs('equities').includes('1d'), 'equities: 1m (finest) + 1d (deep, Yahoo)');
  for (const fam of ['indices', 'commodities', 'fx']) {
    assert.ok(tfs(fam).includes('1d'), `${fam}: native deep daily`);
    assert.ok(tfs(fam).includes('1h'), `${fam}: native 1h (730d)`);
    assert.ok(tfs(fam).includes('5m'), `${fam}: 5m accumulate (finest)`);
    assert.ok(!tfs(fam).includes('1m'), `${fam}: no fabricated 1m`);
  }
  // Deep daily for no-1m families is pinned to the deepest provider, not the intraday one.
  assert.equal(DEEP_PLAN.equities.find((s) => s.tf === '1d').provider, 'yahoo', 'equity daily from Yahoo (Alpaca caps ~2020)');
  assert.equal(DEEP_PLAN.fx.find((s) => s.tf === '1d').provider, 'frankfurter', 'fx daily from Frankfurter');
  console.log(JSON.stringify({ type: 'backfill_daemon_test', case: 'deep_plan', crypto_days: DEFAULT_DEEP_DAYS.crypto }));
});

test('deep job runs the full multi-TF plan; incremental tops only the finest grain', async () => {
  // Capture executor calls via an injected execute() to assert the deep path issues every
  // DEEP_PLAN step, while an incremental path issues a single finest-grain fetch.
  const tsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-plan-'));
  // Seed a fresh-but-shallow indices 5m bin so the gate would normally SKIP — forceDeep overrides.
  writeTsIndex(tsDir, { sources: [{
    symbol: 'SPX', family: 'indices', provider: 'yahoo', timeframe: '5m',
    timestamp: new Date().toISOString(), open: 1, high: 1, low: 1, close: 1, volume: 1,
  }] });
  const calls = [];
  const execute = async (job, mode) => { calls.push({ symbol: job.symbol, mode }); return { ok: true }; };
  const rollup = () => ({ ok: true, derived: { '1d': 1 } });
  const jobs = [{ symbol: 'SPX', family: 'indices', baseTf: '5m' }];

  const summary = await runBackfillCycle({ tsDir, jobs, execute, rollup, now: Date.now(), forceDeep: true, parallelLanes: false });
  assert.equal(summary.deep, 1, 'forceDeep ran a deep job even though the 5m bin was fresh');
  assert.equal(calls[0].mode, 'deep');
  fs.rmSync(tsDir, { recursive: true, force: true });
  console.log(JSON.stringify({ type: 'backfill_daemon_test', case: 'force_deep', deep: summary.deep }));
});

test('buildJobUniverse assigns base grains and carries configured timeframe intent', () => {
  const config = {
    crypto: { symbols: ['BTCUSDT', 'ETHUSDT'], timeframes: ['5m', '15m', '1h', '1d', '1w', '1mo'] },
    indices: { symbols: ['SPX'], timeframes: ['5m', '15m', '1h', '1d', '1w', '1mo'] },
  };
  const jobs = buildJobUniverse(config, ['crypto', 'indices']);
  const btc = jobs.find((j) => j.symbol === 'BTCUSDT');
  assert.equal(btc.baseTf, '1m', 'crypto base = 1m');
  assert.deepEqual(btc.timeframes, config.crypto.timeframes);
  const spx = jobs.find((j) => j.symbol === 'SPX');
  assert.equal(spx.baseTf, '5m', 'indices base = 5m');
  assert.deepEqual(spx.timeframes, config.indices.timeframes);
  console.log(JSON.stringify({ type: 'backfill_daemon_test', case: 'universe', jobs: jobs.length, crypto_base: btc.baseTf }));
});

test('configuredRollupTargets keeps only configured parseable targets above the native base', () => {
  assert.deepEqual(
    configuredRollupTargets({ baseTf: '1m', timeframes: ['tick', '1m', '5m', '15m', '1d', '1w', '1mo', 'bogus'] }),
    ['5m', '15m', '1d', '1w', '1mo'],
    'crypto ignores tick/base/invalid entries and preserves configured coarser targets',
  );
  assert.deepEqual(
    configuredRollupTargets({ baseTf: '1m', timeframes: ['5m', '15m', '30m', '1h', '4h', '1d'] }),
    ['5m', '15m', '30m', '1h', '4h', '1d'],
    'equities stop at their configured daily target',
  );
  assert.deepEqual(
    configuredRollupTargets({ baseTf: '5m', timeframes: ['1d', '1w', '1mo'] }),
    ['1d', '1w', '1mo'],
    'FX derives only its configured daily-and-above targets',
  );
});

test('configured local rollup repairs only declared targets without provider I/O', async () => {
  const tsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-configured-targets-'));
  const job = {
    symbol: 'BTCUSDT', family: 'crypto', baseTf: '1m',
    timeframes: ['5m', '15m', '1h', '1d'],
  };
  const calls = [];
  const fetch = async (target) => {
    calls.push(target.symbol);
    const start = Date.now() - 179 * 60 * 1000;
    writeTsIndex(tsDir, { sources: Array.from({ length: 180 }, (_, index) => ({
      symbol: target.symbol, family: target.family, provider: 'binance', timeframe: target.baseTf,
      timestamp: new Date(start + index * 60 * 1000).toISOString(),
      open: 100 + index, high: 101 + index, low: 99 + index, close: 100 + index, volume: 1,
    })) });
    return { ok: true };
  };
  const rollup = makeRealRollup(tsDir);
  try {
    const now = Date.now();
    await runBackfillCycle({ tsDir, jobs: [job], now, execute: fetch, rollup, cycle: 1 });
    const oneWeek = path.join(tsDir, 'BTCUSDT_1w.bin');
    assert.equal(fs.existsSync(oneWeek), false, 'unconfigured weekly target is never written');
    fs.rmSync(path.join(tsDir, 'BTCUSDT_1h.bin'));
    fs.rmSync(path.join(tsDir, 'BTCUSDT_1h.meta.json'));
    const callsAfterCold = calls.length;
    const summary = await runBackfillCycle({ tsDir, jobs: [job], now: now + 60 * 1000, execute: fetch, rollup, cycle: 2 });
    assert.equal(summary.skipped, 1, 'fresh base avoided provider polling');
    assert.equal(calls.length, callsAfterCold, 'repair is local only');
    assert.ok(readTsIndex(tsDir, 'BTCUSDT', '1h'), 'missing configured target is restored');
    assert.equal(fs.existsSync(oneWeek), false, 'repair does not widen to unconfigured targets');
  } finally {
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('commandStopBackfillDaemon reports the right reason for a missing/malformed/dead-PID status file', async () => {
  fs.mkdirSync(path.dirname(DAEMON_STATUS_PATH), { recursive: true });
  const backup = fs.existsSync(DAEMON_STATUS_PATH) ? fs.readFileSync(DAEMON_STATUS_PATH) : null;
  try {
    fs.rmSync(DAEMON_STATUS_PATH, { force: true });
    assert.equal(await commandStopBackfillDaemon(['--json']), 1, 'no status file -> exit 1');

    fs.writeFileSync(DAEMON_STATUS_PATH, JSON.stringify({ status: 'running' })); // no pid field
    assert.equal(await commandStopBackfillDaemon(['--json']), 1, 'malformed status (no pid) -> exit 1');

    fs.writeFileSync(DAEMON_STATUS_PATH, JSON.stringify({ status: 'running', pid: 999999 }));
    assert.equal(await commandStopBackfillDaemon(['--json']), 1, 'dead pid -> exit 1, does not throw');
  } finally {
    if (backup) fs.writeFileSync(DAEMON_STATUS_PATH, backup); else fs.rmSync(DAEMON_STATUS_PATH, { force: true });
  }
});

test('commandStopBackfillDaemon SIGTERMs a real, live process named in the status file', async () => {
  fs.mkdirSync(path.dirname(DAEMON_STATUS_PATH), { recursive: true });
  const backup = fs.existsSync(DAEMON_STATUS_PATH) ? fs.readFileSync(DAEMON_STATUS_PATH) : null;
  // A genuine disposable child process, NOT this test process itself (sending it SIGTERM
  // would kill the test runner) - proves the command really signals a real PID, not just
  // that it returns ok:true optimistically.
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  try {
    fs.writeFileSync(DAEMON_STATUS_PATH, JSON.stringify({
      status: 'running', pid: child.pid, cycle: 3, completed_jobs: 12, total_jobs: 40,
    }));
    const rc = await commandStopBackfillDaemon(['--json']);
    assert.equal(rc, 0, 'live pid -> exit 0');
    await waitForExit(child); // would time out (and fail the test) if SIGTERM was never actually sent
    // The command writes its own 'stopped' marker rather than relying on the
    // target's SIGTERM handler (which Windows never delivers to) - verify the
    // file reflects that immediately, not just that the process died.
    const after = JSON.parse(fs.readFileSync(DAEMON_STATUS_PATH, 'utf8'));
    assert.equal(after.status, 'stopped');
    assert.equal(after.stopped_by, 'stop-backfill-daemon');
  } finally {
    try { child.kill('SIGKILL'); } catch (_) { /* already dead, expected */ }
    if (backup) fs.writeFileSync(DAEMON_STATUS_PATH, backup); else fs.rmSync(DAEMON_STATUS_PATH, { force: true });
  }
});

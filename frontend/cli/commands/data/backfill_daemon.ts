'use strict';
/**
 * backfill_daemon.ts -- passive background market-data poller.
 *
 * Wired as `sovereign backfill-daemon`. Once running (e.g. the Docker `backfill`
 * service), it keeps every configured symbol backfilled at its base grain and rolls
 * it up to the family-configured coarser timeframes, printing a per-symbol decision
 * line and a per-cycle JSON summary for easy debugging.
 *
 * Cache-aware: before polling a provider it checks what's already stored (bar count +
 * last-bar age) and only fetches symbols whose base bin is MISSING (deep backfill) or
 * STALE (incremental refresh). Fresh symbols are skipped, never silently re-fetched.
 *
 * Parallel provider lanes: crypto (Binance), equities (Alpaca), and Yahoo families
 * (indices/commodities/fx) run concurrently — one lane per provider — so a slow
 * Binance deep backfill doesn't block Yahoo or Alpaca and vice-versa.
 *
 * Mixed base grain: crypto + US equities use a native 1m base (5m/15m/… derived);
 * Yahoo families (indices/commodities/fx) use a 5m base (Yahoo only serves ~7d of 1m).
 *
 * The core `runBackfillCycle` takes injected executors so it is unit-testable without
 * network; `commandBackfillDaemon` wires the real ingest commands.
 */

const {
  optionValue, hasFlag, numericOption, printPayload,
} = require('../../lib/utils.ts');
const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  rollupTargetsAboveBase, rollupFromBase, DEFAULT_TS_DIR,
  commandCryptoDeepBackfill, commandEquityDeepBackfill, commandFiveMinAccumulate, commandIngest,
} = require('./data.ts');
const { runPolymarketArchiveIngest } = require('../trade/trade_polymarket.ts');
const { parseTimeframeMs } = require('../../../../backend/scripts/data_ops/ingest_market_data/constants.ts');
const { isFresh, readCoverage } = require('../../../../backend/data/storage/coverage.ts');
const {
  buildWriterJobUniverse,
  PRICE_BEARING_FAMILIES,
  FAMILY_PROVIDER,
} = require('../../../../backend/data/ingestion/symbols/configured_universe.ts');
const { errorCode, writeServiceHeartbeat } = require('../../../../backend/services/runtime/service_heartbeat.ts');

const ALL_FAMILIES = [...PRICE_BEARING_FAMILIES];

// Provider lane each family belongs to.
const FAMILY_LANE: Record<string, string> = { ...FAMILY_PROVIDER };

// Max concurrent jobs per provider lane (Yahoo rate-limits at ~429 above ~8).
const LANE_CONCURRENCY: Record<string, number> = { binance: 3, alpaca: 3, yahoo: 5, polymarket: 2 };

// HARD memory-safe ceiling per lane — a `--concurrency` override is clamped to this.
// The 1m lanes (binance/alpaca) touch multi-million-row bins (BTCUSDT 1m ≈ 3M records);
// each in-flight job transiently materializes the existing bin as JS objects in the
// merge-write, so running too many at once exhausts the V8 heap (OOM). Yahoo bins are
// 5m and ~100× smaller, so that lane can take the full override. A lane absent here is
// uncapped. (See windowed-rollup wiring below, which removes the second full-bin read.)
const LANE_MAX_CONCURRENCY: Record<string, number> = { binance: 3, alpaca: 3, polymarket: 2 };

// Poll starts are globally paced in addition to the per-provider concurrency caps.
// This prevents three lanes from all opening network/file/merge work at the same
// instant on a small host. CLI defaults are intentionally conservative; tests may
// pass zero or inject a clock/sleep implementation.
const DEFAULT_POLL_GAP_MS = 500;
const DEFAULT_WARMUP_JOBS = 4;
const DEFAULT_WARMUP_GAP_MS = 1500;
const DEFAULT_JITTER_MS = 125;
const DEFAULT_HIGH_LOAD_RATIO = 1.25;
const DEFAULT_HIGH_MEMORY_RATIO = 0.8;

const DAY_MS = 86400000;
const DAEMON_STATUS_PATH = path.resolve(__dirname, '../../../../storage/data/cache/backfill_daemon_status.json');
const DAEMON_LOCK_PATH = path.resolve(__dirname, '../../../../storage/data/cache/backfill_daemon.lock');

function getDirectorySizeBytes(dirPath: string): number {
  try {
    if (!fs.existsSync(dirPath)) return 0;
    let total = 0;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile()) {
        try {
          const st = fs.statSync(path.join(dirPath, entry.name));
          total += st.size;
        } catch {}
      }
    }
    return total;
  } catch {
    return 0;
  }
}

// What: Status-file write throttle interval for the backfill daemon.
// Does: Limits non-forced daemon status JSON flushes to at most once every 5 seconds.
// Why: Without throttling, multi-symbol backfill loops rewrite the status file on every tick and cause excessive SSD write churn.
const STATUS_FLUSH_INTERVAL_MS = 5000;
let lastDaemonStatusWrite = 0;

const lastDaemonStatusWriteByPath = new Map<string, number>();

/**
 * What is it?
 *   Throttled atomic status writer for the backfill daemon.
 * What does it do?
 *   Writes the daemon status JSON atomically via temp-file rename when forced or past the flush interval.
 * Why is it needed?
 *   Prevents high-frequency job progress updates from saturating disk I/O while keeping status files crash-safe.
 */
function writeBackfillDaemonStatus(
  status: Record<string, unknown>,
  { force = false, path: targetPath = DAEMON_STATUS_PATH, nowMs = Date.now() }: { force?: boolean; path?: string; nowMs?: number } = {},
): boolean {
  const prev = lastDaemonStatusWriteByPath.get(targetPath) ?? 0;
  if (!force && prev > 0 && nowMs - prev < STATUS_FLUSH_INTERVAL_MS) return false;
  lastDaemonStatusWriteByPath.set(targetPath, nowMs);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${nowMs}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(status, null, 2)}\n`);
  fs.renameSync(tempPath, targetPath);
  return true;
}

function writeDaemonStatus(status: Record<string, unknown>, opts: { force?: boolean; path?: string; nowMs?: number } = {}): boolean {
  return writeBackfillDaemonStatus(status, opts);
}

let lastBackfillHeartbeatWrite = 0;

function writeBackfillHeartbeat(patch: Record<string, unknown>, { force = false } = {}): void {
  const now = Date.now();
  if (!force && now - lastBackfillHeartbeatWrite < STATUS_FLUSH_INTERVAL_MS) return;
  lastBackfillHeartbeatWrite = now;
  try {
    writeServiceHeartbeat('backfill', patch);
  } catch (_) {
    // Observability cannot be allowed to stop the data writer.
  }
}

function stopResult(args: string[], payload: { ok: boolean } & Record<string, unknown>): number {
  printPayload(payload, args);
  return payload.ok ? 0 : 1;
}

interface StopBackfillDaemonOptions {
  statusPath?: string;
  readFile?: (filePath: string) => string;
  kill?: (pid: number, signal: number | NodeJS.Signals) => void;
  now?: () => number;
  writeStatus?: (status: Record<string, unknown>, opts?: { force?: boolean; path?: string; nowMs?: number }) => boolean;
}

function stopBackfillDaemon(opts: StopBackfillDaemonOptions = {}): { ok: boolean; pid?: number; status?: string; error?: string } {
  const statusPath = opts.statusPath || DAEMON_STATUS_PATH;
  const readFile = opts.readFile || ((p: string) => fs.readFileSync(p, 'utf8'));
  const killFn = opts.kill || ((pid: number, sig: number | NodeJS.Signals) => { process.kill(pid, sig); });
  const nowFn = opts.now || Date.now;
  const writeStatus = opts.writeStatus || ((st: Record<string, unknown>, o?: { force?: boolean }) => writeBackfillDaemonStatus(st, { ...o, path: statusPath, nowMs: nowFn() }));

  let status: Record<string, unknown>;
  try {
    status = JSON.parse(readFile(statusPath));
  } catch (_error) {
    return { ok: false, error: 'Backfill daemon status file is missing or unreadable.' };
  }

  const pid = Number(status.pid);
  if (!Number.isInteger(pid) || pid <= 0) {
    return { ok: false, error: 'Backfill daemon status does not contain a valid PID.' };
  }
  try {
    killFn(pid, 0);
  } catch (_error) {
    return { ok: false, error: `Backfill daemon PID ${pid} is not running.` };
  }

  try {
    killFn(pid, 'SIGTERM');
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Could not stop backfill daemon PID ${pid}: ${errMsg}` };
  }
  const isoNow = new Date(nowFn()).toISOString();
  writeStatus({
    ...status,
    status: 'stopped',
    stopped_at: isoNow,
    stopped_by: 'stop-backfill-daemon',
    updated_at: isoNow,
  }, { force: true });
  return { ok: true, pid, status: 'stopped' };
}

async function commandStopBackfillDaemon(args: string[]): Promise<number> {
  return stopResult(args, stopBackfillDaemon());
}
// Floor a timestamp to its UTC-day boundary — a multiple of every intraday interval up
// to 4h, so a rollup window starting here produces no partial coarse bars.
function utcDayFloor(ms: number): number { return Math.floor(ms / DAY_MS) * DAY_MS; }

// Default fetch windows (days). Deep = first-fill cold history; incremental = recent
// top-up for a stale-but-present bin (kept >5 because the native intraday fetch path
// requires --days > 5).
// Deep = first-fill cold history. Crypto/equity 1m reach back to listing / the provider
// floor (Binance to listing; Alpaca ~2016), so their windows are long. Yahoo families
// have no deep intraday (≤30m capped ~60d), so their deep job only fills the recent 5m
// window — their historical depth comes from the daily guard below, not this number.
const DEFAULT_DEEP_DAYS: Record<string, number> = { crypto: 5650, equities: 7650, indices: 7650, commodities: 7650, fx: 7650, prediction_market: 365 };
const INCREMENTAL_DAYS = 7;

// Per-family DEEP acquisition plan: every timeframe to fetch NATIVELY at its maximum
// depth from the deepest-capable provider, so one "Deep Backfill" run restores full
// history at the finest grain each provider offers:
//   - crypto: Binance 1m spans listing→now → 5m…1mo (incl. daily) all derive from it.
//   - equities: Alpaca 1m only reaches ~2020, so deep daily is fetched from Yahoo (→1998).
//   - indices/commodities/fx: no provider 1m; 5m via range-accumulate (~60d), plus native
//     1h (~730d) and deep daily (Yahoo, or Frankfurter for fx → ~20y).
// A deep job runs every step PER-SYMBOL (so the bulk-ingest freshness gate can't skip it);
// rollup then refines the recent overlap and rebuilds 1w/1mo from the deep daily. The
// merge keeps higher-priority recent bars (Alpaca) and deeper native bars. Supersedes the
// older deepAlsoNeedsDaily guard. `days:null` ⇒ use the family's DEFAULT_DEEP_DAYS window.
interface DeepPlanStep {
  tf: string;
  kind: string;
  days: number | null;
  provider?: string;
}

const DEEP_PLAN: Record<string, DeepPlanStep[]> = {
  crypto:      [{ tf: '1m', kind: 'crypto', days: null }],
  equities:    [{ tf: '1m', kind: 'equity', days: null },
                { tf: '1d', kind: 'ingest', provider: 'yahoo', days: 7300 }],
  indices:     [{ tf: '1d', kind: 'ingest', provider: 'yahoo', days: 7300 },
                { tf: '1h', kind: 'ingest', provider: 'yahoo', days: 730 },
                { tf: '5m', kind: 'accumulate', days: null }],
  commodities: [{ tf: '1d', kind: 'ingest', provider: 'yahoo', days: 7300 },
                { tf: '1h', kind: 'ingest', provider: 'yahoo', days: 730 },
                { tf: '5m', kind: 'accumulate', days: null }],
  fx:          [{ tf: '1d', kind: 'ingest', provider: 'frankfurter', days: 7300 },
                { tf: '1h', kind: 'ingest', provider: 'yahoo', days: 730 },
                { tf: '5m', kind: 'accumulate', days: null }],
  prediction_market: [{ tf: '1h', kind: 'polymarket', days: null }],
};

/**
 * buildJobUniverse(config, families) -- one row per (symbol, family) at its base grain.
 * @returns {Array<{symbol:string, family:string, baseTf:string}>}
 */
interface BackfillJob {
  symbol: string;
  family: string;
  baseTf: string;
  timeframes?: string[] | undefined;
}

interface FreshnessGate {
  fresh?: boolean;
  reason?: string;
  lastBarMs?: number | null;
}

interface RollupOutcome {
  ok: boolean;
  derived?: Record<string, number>;
  error?: string;
  source_bars?: number;
  base_timeframe?: string;
}

interface PacingInfo {
  lane: string;
  started: number;
  wait_ms: number;
  gap_ms: number;
  pressured: boolean;
}

interface ResourceProbeResult {
  load_ratio?: number;
  memory_ratio?: number;
}

interface PollPacerOptions {
  gapMs?: number | undefined;
  warmupJobs?: number | undefined;
  warmupGapMs?: number | undefined;
  jitterMs?: number | undefined;
  highLoadRatio?: number | undefined;
  highMemoryRatio?: number | undefined;
  adaptiveMultiplier?: number | undefined;
  now?: (() => number) | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  random?: (() => number) | undefined;
  resourceProbe?: (() => ResourceProbeResult) | undefined;
}

interface PollPacer {
  acquire: (lane: string) => Promise<PacingInfo>;
  getState: () => { started: number; next_start_at: number };
}

function buildJobUniverse(config: Record<string, unknown>, families: string[] = ALL_FAMILIES): BackfillJob[] {
  return buildWriterJobUniverse(config, families);
}

function configuredRollupTargets(job: BackfillJob): string[] {
  const baseMs = parseTimeframeMs(job.baseTf);
  const configured: string[] = Array.isArray(job.timeframes) && job.timeframes.length > 0
    ? job.timeframes
    : rollupTargetsAboveBase(job.baseTf);
  return [...new Set(configured)]
    .filter((timeframe: string) => {
      const timeframeMs = parseTimeframeMs(timeframe);
      return timeframeMs !== null && baseMs !== null && timeframeMs > baseMs;
    })
    .sort((left: string, right: string) => (parseTimeframeMs(left) ?? 0) - (parseTimeframeMs(right) ?? 0));
}

// Map a freshness gate result to the action the daemon takes.
function decideAction(gate: FreshnessGate): 'deep' | 'skip' | 'incremental' {
  if (gate.reason === 'missing' || gate.reason === 'empty') return 'deep';
  if (gate.fresh) return 'skip';
  return 'incremental'; // stale or no-threshold
}

function fmtAge(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return 'n/a';
  const m = Math.round(ms / 60000);
  if (m < 90) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

function defaultResourceProbe(): ResourceProbeResult {
  const cpus = Math.max(1, os.cpus().length || 1);
  const load = os.loadavg()[0] || 0;
  const memory = process.memoryUsage();
  return {
    load_ratio: load / cpus,
    memory_ratio: memory.rss / Math.max(1, os.totalmem()),
  };
}

function sleepMs(ms: number): Promise<void> {
  if (!ms) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * createPollPacer -- one global token schedule shared by every provider lane.
 * The schedule is deliberately start-based: a slow request does not hold the
 * token, while simultaneous new requests cannot stampede the machine.
 */
function createPollPacer(options: PollPacerOptions = {}): PollPacer {
  const gapMs = Math.max(0, Number(options.gapMs ?? DEFAULT_POLL_GAP_MS));
  const warmupJobs = Math.max(0, Number(options.warmupJobs ?? DEFAULT_WARMUP_JOBS));
  const warmupGapMs = Math.max(gapMs, Number(options.warmupGapMs ?? DEFAULT_WARMUP_GAP_MS));
  const jitterMs = Math.max(0, Number(options.jitterMs ?? DEFAULT_JITTER_MS));
  const highLoadRatio = Math.max(0, Number(options.highLoadRatio ?? DEFAULT_HIGH_LOAD_RATIO));
  const highMemoryRatio = Math.max(0, Number(options.highMemoryRatio ?? DEFAULT_HIGH_MEMORY_RATIO));
  const adaptiveMultiplier = Math.max(1, Number(options.adaptiveMultiplier ?? 2));
  const now = options.now || (() => Date.now());
  const sleep = options.sleep || sleepMs;
  const random = options.random || Math.random;
  const probe = options.resourceProbe || defaultResourceProbe;
  let nextStartAt = now();
  let started = 0;
  let chain: Promise<void> = Promise.resolve();

  async function acquire(lane: string): Promise<PacingInfo> {
    let result!: PacingInfo;
    // Serialise token allocation without serialising the actual provider request.
    const turn = chain.then(async () => {
      const resource = probe() || {};
      const pressure = Number(resource.load_ratio) > highLoadRatio || Number(resource.memory_ratio) > highMemoryRatio;
      const baseGap = started < warmupJobs ? warmupGapMs : gapMs;
      const gap = pressure ? baseGap * adaptiveMultiplier : baseGap;
      const jitter = jitterMs ? Math.floor(random() * (jitterMs + 1)) : 0;
      const target = Math.max(now(), nextStartAt);
      const wait = target - now();
      if (wait > 0) await sleep(wait);
      const grantedAt = now();
      nextStartAt = grantedAt + gap + jitter;
      started += 1;
      result = { lane, started, wait_ms: Math.max(0, wait), gap_ms: gap, pressured: pressure };
    });
    chain = turn.catch(() => {});
    await turn;
    return result;
  }

  return { acquire, getState: () => ({ started, next_start_at: nextStartAt }) };
}

/**
 * runWithConcurrency -- run async fn over items with a bounded concurrency pool.
 * JS is single-threaded so shared state mutations between awaits are safe.
 */
async function runWithConcurrency<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  const executing = new Set<Promise<void>>();
  for (const item of items) {
    const p: Promise<void> = fn(item).finally(() => executing.delete(p));
    executing.add(p);
    if (executing.size >= limit) await Promise.race(executing);
  }
  await Promise.all(executing);
}

/**
 * groupIntoLanes -- split a flat job list into provider lanes.
 * @returns {Array<{lane:string, concurrency:number, jobs:Array}>}
 */
function groupIntoLanes(jobs: BackfillJob[], concurrencyOverride?: number): Array<{ lane: string; concurrency: number; jobs: BackfillJob[] }> {
  const map: Record<string, BackfillJob[]> = {};
  for (const job of jobs) {
    const lane = FAMILY_LANE[job.family] || 'yahoo';
    if (!map[lane]) map[lane] = [];
    map[lane]!.push(job);
  }
  return Object.entries(map).map(([lane, laneJobs]) => {
    const requested = concurrencyOverride || LANE_CONCURRENCY[lane] || 3;
    const ceiling = LANE_MAX_CONCURRENCY[lane]; // undefined = uncapped
    const concurrency = ceiling ? Math.min(requested, ceiling) : requested;
    return { lane, concurrency, jobs: laneJobs };
  });
}

/**
 * runBackfillCycle -- one pass over the job universe.
 *
 * When o.parallelLanes === true (default), jobs are grouped by provider lane
 * (binance/alpaca/yahoo) and all lanes run concurrently with per-lane concurrency
 * limits. When false, jobs run sequentially (useful for deterministic tests).
 *
 * @param {object} o
 * @param {string} o.tsDir
 * @param {Array<{symbol,family,baseTf,timeframes?:string[]}>} o.jobs
 * @param {number} [o.now]
 * @param {(job, mode, days) => Promise<{ok:boolean, error?:string}>} o.execute
 * @param {(job) => {ok:boolean, derived?:object, error?:string}} o.rollup
 * @param {(line:string) => void} [o.log]
 * @param {(tsDir,symbol,tf,family,now)=>object} [o.freshness]
 * @param {number} [o.cycle]
 * @param {boolean} [o.parallelLanes]  default true
 */
interface BackfillCycleOptions {
  tsDir: string;
  jobs: BackfillJob[];
  now?: number | undefined;
  execute: (job: BackfillJob, mode: 'deep' | 'incremental', days: number) => Promise<{ ok: boolean; error?: string | undefined }>;
  rollup: (job: BackfillJob, action: string) => RollupOutcome;
  log?: ((line: string) => void) | undefined;
  freshness?: ((tsDir: string, symbol: string, tf: string, family: string, now: number) => FreshnessGate) | undefined;
  cycle?: number | undefined;
  parallelLanes?: boolean | undefined;
  concurrency?: number | undefined;
  deepDays?: Record<string, number> | undefined;
  incrementalDays?: number | undefined;
  forceDeep?: boolean | undefined;
  pollPacer?: PollPacer | undefined;
  pollGapMs?: number | undefined;
  warmupJobs?: number | undefined;
  warmupGapMs?: number | undefined;
  jitterMs?: number | undefined;
  resourceProbe?: (() => ResourceProbeResult) | undefined;
  getDirSize?: ((tsDir: string) => number) | undefined;
  onPollStart?: ((job: BackfillJob, pacing: PacingInfo) => void) | undefined;
  onJobDone?: ((job: BackfillJob, outcome: string | { ok?: boolean; action?: string; error?: unknown }) => void) | undefined;
}

interface BackfillCycleFailure {
  symbol: string;
  family: string;
  action: string;
  stage?: string;
  error: string;
}

interface BackfillCycleSummary {
  cycle: number;
  scanned: number;
  deep: number;
  incremental: number;
  skipped: number;
  rolled_up: number;
  derived_targets: number;
  rollup_errors: number;
  errors: number;
  failures: BackfillCycleFailure[];
  elapsed_s?: number;
  polls_started?: number;
  mb_added?: number;
  storage_total_mb?: number;
}

async function runBackfillCycle(o: BackfillCycleOptions): Promise<BackfillCycleSummary> {
  // What is it? Path-traversal and identity guard for backfill jobs.
  // What does it do? Validates every job symbol before reading coverage, creating locks, or invoking executors.
  // Why is it needed? Prevents path-like symbols (such as ../outside) from escaping tsDir during storage or rollup operations.
  for (const job of o.jobs || []) {
    if (!job?.symbol || typeof job.symbol !== 'string' || job.symbol.includes('..') || !/^[A-Za-z0-9._:-]+$/.test(job.symbol)) {
      throw new Error(`invalid backfill job identity: ${String(job?.symbol)}`);
    }
  }
  const tsDir = o.tsDir;
  const now = o.now || Date.now();
  const log = o.log || (() => {});
  const freshness = o.freshness || isFresh;
  const cycle = o.cycle || 1;
  const deepDays = o.deepDays || DEFAULT_DEEP_DAYS;
  const incrementalDays = o.incrementalDays || INCREMENTAL_DAYS;
  const parallelLanes = o.parallelLanes !== false; // default true
  const pollPacer = o.pollPacer || createPollPacer({
    gapMs: o.pollGapMs,
    warmupJobs: o.warmupJobs,
    warmupGapMs: o.warmupGapMs,
    jitterMs: o.jitterMs,
    resourceProbe: o.resourceProbe,
  });

  const summary: BackfillCycleSummary = { cycle, scanned: 0, deep: 0, incremental: 0, skipped: 0, rolled_up: 0, derived_targets: 0, rollup_errors: 0, errors: 0, failures: [] };
  const start = Date.now();
  const startBytes = typeof o.getDirSize === 'function' ? o.getDirSize(tsDir) : getDirectorySizeBytes(tsDir);

  // Keep both fresh-base repair and post-fetch derivation on one visible outcome path.
  function applyRollup(job: BackfillJob, action: string, roll: RollupOutcome | null | undefined, label: string): boolean {
    if (!roll || !roll.ok) {
      const error = (roll && roll.error) || 'rollup failed';
      summary.errors += 1;
      summary.rollup_errors += 1;
      summary.failures.push({ symbol: job.symbol, family: job.family, action, stage: 'rollup', error });
      log(`[BACKFILL] ${job.symbol}  rollup failed: ${error}`);
      if (o.onJobDone) o.onJobDone(job, 'rollup_failed');
      return false;
    }
    summary.rolled_up += 1;
    const derivedTargetCount = Object.keys(roll.derived || {}).length;
    summary.derived_targets += derivedTargetCount;
    if (derivedTargetCount > 0) log(`[BACKFILL] ${job.symbol}  +${derivedTargetCount} configured TF${label}`);
    return true;
  }

  // Process a single job — shared by both sequential and parallel paths.
  async function processJob(job: BackfillJob): Promise<void> {
    summary.scanned += 1;
    const gate = freshness(tsDir, job.symbol, job.baseTf, job.family, now);
    let action = decideAction(gate);
    // --deep-all: force every live symbol through the full DEEP_PLAN (ignore fresh/stale),
    // but still respect dead-symbol markers so delisted symbols aren't retried each run.
    if (o.forceDeep && gate.reason !== 'not_found') action = 'deep';

    if (action === 'skip') {
      summary.skipped += 1;
      // Check whether any configured derived bin is actually missing or stale.
      // If all derived bins are already present and up-to-date with the base bin,
      // skip rollup entirely to prevent redundant disk write wear.
      const targets = configuredRollupTargets(job);
      let needsRepair = false;
      if (targets.length > 0) {
        for (const tf of targets) {
          const cov = readCoverage(tsDir, job.symbol, tf, now);
          const tfMs = parseTimeframeMs(tf) || 0;
          if (!cov || !cov.exists || cov.count === 0 || (gate.lastBarMs && (!cov.lastBarMs || cov.lastBarMs + tfMs <= gate.lastBarMs))) {
            needsRepair = true;
            break;
          }
        }
      }

      if (needsRepair) {
        try {
          if (!applyRollup(job, action, o.rollup(job, 'refresh'), ' refresh')) return;
        } catch (error: unknown) {
          const errMsg = error instanceof Error ? error.message : String(error);
          if (!applyRollup(job, action, { ok: false, error: errMsg }, ' refresh')) return;
        }
      }
      if (gate.reason === 'not_found') log(`[BACKFILL] ${job.symbol}  ✗ no data on provider (skip 7d)`);
      if (o.onJobDone) o.onJobDone(job, 'skipped');
      return;
    }

    const days = action === 'deep' ? (deepDays[job.family] || 59) : incrementalDays;
    log(`[BACKFILL] ${job.symbol}  → ${action.toUpperCase()} ${days}d`);

    const baseBinPath = path.join(tsDir, `${job.symbol}_${job.baseTf}.bin`);
    let preBytes = 0;
    try { preBytes = fs.statSync(baseBinPath).size; } catch (_) {}

    const t0 = Date.now();
    let res: { ok: boolean; error?: string | undefined };
    try {
      const pacing = await pollPacer.acquire(FAMILY_LANE[job.family] || 'yahoo');
      if (o.onPollStart) o.onPollStart(job, pacing);
      res = await o.execute(job, action, days);
    } catch (err: unknown) {
      res = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

    if (!res || !res.ok) {
      summary.errors += 1;
      summary.failures.push({ symbol: job.symbol, family: job.family, action, error: (res && res.error) || 'fetch failed' });
      log(`[BACKFILL] ${job.symbol}  FAILED  ${(res && res.error) || 'fetch failed'}`);
      if (o.onJobDone) o.onJobDone(job, 'failed');
      return;
    }
    if (action === 'deep') summary.deep += 1; else summary.incremental += 1;

    let postBytes = 0;
    try { postBytes = fs.statSync(baseBinPath).size; } catch (_) {}
    const deltaBytes = Math.max(0, postBytes - preBytes);
    const deltaStr = deltaBytes > 0 ? ` (+${(deltaBytes / (1024 * 1024)).toFixed(2)} MB)` : '';
    log(`[BACKFILL] ${job.symbol}  ok  ${elapsed}s${deltaStr}`);

    // Derive coarser bins from the freshly-written base bin. For an incremental
    // top-up only the recent window needs re-deriving, so the action is passed
    // through — the real rollup uses it to read just the tail of the base bin.
    try {
      if (!applyRollup(job, action, o.rollup(job, action), '')) return;
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : String(error);
      if (!applyRollup(job, action, { ok: false, error: errMsg }, '')) return;
    }
    if (o.onJobDone) o.onJobDone(job, 'ok');
  }

  if (parallelLanes) {
    const lanes = groupIntoLanes(o.jobs, o.concurrency);
    await Promise.all(
      lanes.map((l) => runWithConcurrency(l.jobs, l.concurrency, processJob))
    );
  } else {
    // Sequential — used by tests or when explicitly disabled.
    for (const job of o.jobs) {
      await processJob(job);
    }
  }

  const endBytes = typeof o.getDirSize === 'function' ? o.getDirSize(tsDir) : getDirectorySizeBytes(tsDir);
  const diffBytes = Math.max(0, endBytes - startBytes);
  const mbAdded = Number((diffBytes / (1024 * 1024)).toFixed(2));
  const totalMb = Number((endBytes / (1024 * 1024)).toFixed(2));

  summary.elapsed_s = Number(((Date.now() - start) / 1000).toFixed(1));
  summary.polls_started = pollPacer.getState().started;
  summary.mb_added = mbAdded;
  summary.storage_total_mb = totalMb;
  log(`[BACKFILL] Cycle #${cycle} finished: +${mbAdded} MB added to storage (total: ${totalMb} MB)`);
  log(JSON.stringify({ type: 'backfill_cycle', ...summary }));
  return summary;
}

// Run one DEEP_PLAN acquisition step for a symbol (per-symbol → bypasses the bulk gate).
async function runDeepStep(job: BackfillJob, step: DeepPlanStep, deepDays: number): Promise<number> {
  const sym = job.symbol;
  if (step.kind === 'crypto') {
    return commandCryptoDeepBackfill(['--symbol', sym, '--days', String(deepDays), '--json']);
  }
  if (step.kind === 'equity') {
    return commandEquityDeepBackfill(['--symbol', sym, '--days', String(deepDays), '--json']);
  }
  if (step.kind === 'accumulate') {
    return commandFiveMinAccumulate(['--family', job.family, '--symbol', sym, '--json']);
  }
  if (step.kind === 'polymarket') {
    const res = await runPolymarketArchiveIngest([
      '--symbol', sym,
      '--days', String(deepDays || 365),
      '--timeframe', step.tf || job.baseTf || '1h',
      '--save-ts',
      '--json',
    ]);
    return res && res.ok ? 0 : 1;
  }
  // kind === 'ingest': native fetch of one TF at its max depth from a pinned provider.
  return commandIngest(['--family', job.family, '--symbol', sym, '--timeframe', step.tf,
    '--history-days', String(step.days), '--provider', step.provider, '--force', '--json']);
}

// Real fetch executor. A DEEP job runs the family's full DEEP_PLAN (every TF at max
// native depth, per-symbol, provider-pinned); an INCREMENTAL job tops off only the finest
// grain (rollup then refreshes the recent coarse bars from it).
function makeRealExecutor() {
  return async (job: BackfillJob, mode: 'deep' | 'incremental', days: number): Promise<{ ok: boolean; error?: string | undefined }> => {
    if (mode === 'deep') {
      const steps = DEEP_PLAN[job.family] || [{ tf: job.baseTf, kind: 'accumulate', days: null }];
      let okAny = false;
      const errs: string[] = [];
      for (const step of steps) {
        try {
          const rc = await runDeepStep(job, step, days);
          if (rc === 0) okAny = true; else errs.push(`${step.tf}:exit ${rc}`);
        } catch (e: unknown) {
          errs.push(`${step.tf}:${e instanceof Error ? e.message : String(e)}`);
        }
      }
      return { ok: okAny, error: errs.length ? errs.join('; ') : undefined };
    }
    // incremental: finest-grain top-off only.
    let rc: number;
    if (job.family === 'crypto') {
      rc = await commandCryptoDeepBackfill(['--symbol', job.symbol, '--days', String(days), '--json']);
    } else if (job.family === 'equities') {
      rc = await commandEquityDeepBackfill(['--symbol', job.symbol, '--days', String(days), '--json']);
    } else if (job.family === 'prediction_market') {
      const res = await runPolymarketArchiveIngest([
        '--symbol', job.symbol,
        '--days', String(days || 7),
        '--timeframe', job.baseTf || '1h',
        '--refresh',
        '--save-ts',
        '--json',
      ]);
      rc = res && res.ok ? 0 : 1;
    } else {
      rc = await commandFiveMinAccumulate(['--family', job.family, '--symbol', job.symbol, '--days', String(days), '--json']);
    }
    return { ok: rc === 0, error: rc === 0 ? undefined : `exit ${rc}` };
  };
}

// Real rollup executor: derive every coarser TF above the job's base grain.
// For an incremental top-up, re-derive only the recent window (last incrementalDays
// + 1 day of margin, floored to a UTC-day boundary) instead of the entire deep base
// bin — this is what keeps the daemon's per-cycle rollups off the heap-blowing
// full-bin read. Deep (first-fill) jobs still re-derive the whole freshly-written bin.
function makeRealRollup(tsDir: string, incrementalDays = INCREMENTAL_DAYS) {
  return (job: BackfillJob, action: string): RollupOutcome => {
    const targets = configuredRollupTargets(job);
    if (targets.length === 0) {
      return { ok: true, source_bars: 0, base_timeframe: job.baseTf, derived: {} };
    }
    const opts = action === 'deep'
      ? {}
      : { sinceMs: utcDayFloor(Date.now() - (incrementalDays + 1) * DAY_MS) };
    return rollupFromBase(tsDir, job.symbol, job.baseTf, targets, opts);
  };
}

/**
 * commandBackfillDaemon -- CLI entrypoint. Loops every --interval-secs (or one pass
 * with --once), wiring the real ingest commands as executors.
 */
async function commandBackfillDaemon(args: string[]): Promise<number> {
  // An explicitly selected machine profile is a security/ownership contract.
  // Keep unprofiled local development backward compatible, but never allow a
  // declared developer/client host to become a canonical writer by CLI accident.
  if (process.env.SOVEREIGN_DEPLOYMENT_PROFILE) {
    const { validateDeploymentProfile } = require('../../../../backend/services/runtime/deployment_profile.ts');
    const profile = validateDeploymentProfile(process.env.SOVEREIGN_DEPLOYMENT_PROFILE, { requireWriter: true });
    if (!profile.ok) {
      console.error(`[BACKFILL] Refusing writer start: ${profile.reason}`);
      return 1;
    }
  }
  const intervalSecs = numericOption(args, '--interval-secs', 1800);
  const once = hasFlag(args, '--once');
  const tsDir = optionValue(args, '--ts-dir', DEFAULT_TS_DIR);
  const familyArg: string | null = optionValue(args, '--families', null) || optionValue(args, '--family', null);
  const families = familyArg
    ? familyArg.split(',').map((s: string) => s.trim().toLowerCase()).filter((f: string) => ALL_FAMILIES.includes(f))
    : ALL_FAMILIES;
  const symbolArg: string | null = optionValue(args, '--symbols', null);
  const symbolFilter = symbolArg
    ? new Set(symbolArg.split(',').map((s: string) => s.trim().toUpperCase()).filter(Boolean))
    : null;
  const sequential = hasFlag(args, '--sequential'); // escape hatch for debugging
  const concurrency = numericOption(args, '--concurrency', 0); // 0 = use per-lane defaults
  const deepAll = hasFlag(args, '--deep-all'); // force full DEEP_PLAN for every live symbol
  const pollGapMs = numericOption(args, '--poll-gap-ms', DEFAULT_POLL_GAP_MS);
  const warmupJobs = numericOption(args, '--warmup-jobs', DEFAULT_WARMUP_JOBS);
  const warmupGapMs = numericOption(args, '--warmup-gap-ms', DEFAULT_WARMUP_GAP_MS);
  const jitterMs = numericOption(args, '--poll-jitter-ms', DEFAULT_JITTER_MS);

  // Suppress verbose sub-command output — daemon owns all progress reporting.
  (globalThis as Record<string, unknown>).suppressLogs = true;

  const { acquireLock, releaseLock } = require('../../../../backend/services/runtime/process_lock.ts');
  const locked = acquireLock(DAEMON_LOCK_PATH);
  if (!locked) {
    console.error('[BACKFILL] Error: Backfill daemon is already running (process lock held).');
    return 1;
  }

  const { loadConfig } = require('../../../../backend/scripts/data_ops/ingest_market_data.ts');
  const log = (line: string) => console.log(line);
  const execute = makeRealExecutor();
  const rollup = makeRealRollup(tsDir);

  let cycle = 0;
  let lastSummary: BackfillCycleSummary | null = null;
  let stopping = false;
  const stopDaemon = () => {
    if (stopping) return;
    stopping = true;
    try { releaseLock(DAEMON_LOCK_PATH); } catch (_) {}
    writeDaemonStatus({ status: 'stopped', pid: process.pid, cycle, stopped_at: new Date().toISOString(), updated_at: new Date().toISOString() }, { force: true });
    writeBackfillHeartbeat({ state: 'stopped', attempted: false, next_run_at: null }, { force: true });
    process.exit(0);
  };
  process.once('SIGINT', stopDaemon);
  process.once('SIGTERM', stopDaemon);
  /* eslint-disable no-await-in-loop */
  for (;;) {
    cycle += 1;
    const config = await loadConfig();
    let jobs = buildJobUniverse(config, families);
    if (symbolFilter) jobs = jobs.filter((j) => symbolFilter.has(j.symbol));

    const lanes = groupIntoLanes(jobs, concurrency || undefined);
    const laneStr = lanes.map(l => `${l.lane}×${l.jobs.length}(c=${l.concurrency})`).join('  ');
    log(`[BACKFILL] start: ${jobs.length} jobs — ${laneStr}`);
    if (concurrency) {
      const clamped = lanes.filter(l => l.concurrency < concurrency);
      if (clamped.length) {
        log(`[BACKFILL] note: --concurrency ${concurrency} clamped to ${clamped.map(l => `${l.lane}=${l.concurrency}`).join(' ')} (1m lanes touch multi-million-row bins)`);
      }
    }
    const status: Record<string, unknown> & { completed_jobs: number; last_poll_start?: string } = {
      status: 'running', pid: process.pid, cycle, total_jobs: jobs.length, completed_jobs: 0,
      current_symbol: null, families, once, started_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    };
    writeDaemonStatus(status, { force: true });
    writeBackfillHeartbeat({ state: 'running', next_run_at: null }, { force: true });
    lastSummary = await runBackfillCycle({
      tsDir, jobs, execute, rollup, log, cycle,
      parallelLanes: !sequential,
      concurrency: concurrency || undefined,
      forceDeep: deepAll,
      pollGapMs, warmupJobs, warmupGapMs, jitterMs,
      onPollStart: (job, pacing) => {
        status.current_symbol = job.symbol;
        status.last_poll_start = new Date().toISOString();
        status.last_poll_lane = pacing.lane;
        status.last_poll_wait_ms = pacing.wait_ms;
        status.polls_started = pacing.started;
        status.updated_at = new Date().toISOString();
        writeDaemonStatus(status);
        writeBackfillHeartbeat({ state: 'running', last_attempt_at: status.last_poll_start });
      },
      onJobDone: (job, outcome) => {
        const outcomeObj = typeof outcome === 'object' && outcome !== null ? outcome : null;
        status.completed_jobs += 1;
        status.current_symbol = job.symbol;
        status.last_outcome = {
          ok: outcomeObj ? outcomeObj.ok === true : false,
          symbol: job.symbol,
          family: job.family,
          action: outcomeObj && outcomeObj.action ? String(outcomeObj.action).slice(0, 48) : null,
          error_code: outcomeObj && outcomeObj.error ? errorCode(outcomeObj.error) : null,
        };
        status.updated_at = new Date().toISOString();
        writeDaemonStatus(status);
        writeBackfillHeartbeat({
          state: outcomeObj && outcomeObj.ok === true ? 'healthy' : 'degraded',
          success: outcomeObj ? outcomeObj.ok === true : false,
          error_code: outcomeObj && outcomeObj.error ? errorCode(outcomeObj.error) : null,
        });
      },
    });

    if (once) {
      writeDaemonStatus({
        ...status,
        status: 'idle',
        completed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }, { force: true });
      writeBackfillHeartbeat({ state: lastSummary && lastSummary.errors === 0 ? 'healthy' : 'degraded', success: lastSummary && lastSummary.errors === 0 }, { force: true });
      break;
    }
    writeDaemonStatus({ ...status, status: 'sleeping', next_run_at: new Date(Date.now() + intervalSecs * 1000).toISOString(), updated_at: new Date().toISOString() }, { force: true });
    writeBackfillHeartbeat({ state: lastSummary && lastSummary.errors === 0 ? 'healthy' : 'degraded', success: lastSummary && lastSummary.errors === 0, next_run_at: new Date(Date.now() + intervalSecs * 1000).toISOString() }, { force: true });
    await new Promise((resolve) => setTimeout(resolve, intervalSecs * 1000));
  }
  /* eslint-enable no-await-in-loop */

  if (once && lastSummary) printPayload({ ok: lastSummary.errors === 0, ...lastSummary }, args);
  return lastSummary && lastSummary.errors === 0 ? 0 : 1;
}

interface BackfillDaemonLifecycleOptions {
  once?: boolean;
  intervalMs?: number;
  lockPath?: string;
  acquireLock?: (lockPath: string) => unknown;
  releaseLock?: (lockPath: string, lock?: unknown) => unknown;
  addSignalListener?: (event: string, listener: () => void) => void;
  removeSignalListener?: (event: string, listener: () => void) => void;
  writeStatus?: (status: Record<string, unknown>, opts?: { force?: boolean }) => boolean;
  writeHeartbeat?: (patch: Record<string, unknown>, opts?: { force?: boolean }) => boolean;
  sleep?: (ms: number) => Promise<void>;
  cycle: (cycleNumber: number, hooks: {
    onJobsReady: (totalJobs: number) => void;
    onPollStart: (job: BackfillJob, pacing: PacingInfo) => void;
    onJobDone: (job: BackfillJob, outcome: unknown) => void;
  }) => Promise<BackfillCycleSummary>;
  pid?: number;
}

/**
 * What is it?
 *   Test-injectable lifecycle loop for the backfill daemon.
 * What does it do?
 *   Acquires the daemon lock, runs cycles with progress hooks, handles interval sleep and stop signals, and releases the lock on exit.
 * Why is it needed?
 *   Decouples lock ownership, status throttling, and signal shutdown from CLI argument parsing and process.exit.
 */
async function runBackfillDaemonLifecycle(opts: BackfillDaemonLifecycleOptions): Promise<{
  ok: boolean;
  stopped: boolean;
  summary: BackfillCycleSummary | null;
}> {
  const once = Boolean(opts.once);
  const intervalMs = opts.intervalMs ?? 60_000;
  const lockPath = opts.lockPath || DAEMON_LOCK_PATH;
  const acquire = opts.acquireLock || ((p: string) => {
    const { acquireLock } = require('../../../../backend/services/runtime/process_lock.ts');
    return acquireLock(p);
  });
  const release = opts.releaseLock || ((p: string) => {
    const { releaseLock } = require('../../../../backend/services/runtime/process_lock.ts');
    return releaseLock(p);
  });
  const addListener = opts.addSignalListener || ((ev: string, fn: () => void) => process.once(ev, fn));
  const removeListener = opts.removeSignalListener || ((ev: string, fn: () => void) => process.removeListener(ev, fn));
  const writeStatus = opts.writeStatus || ((st: Record<string, unknown>, o?: { force?: boolean }) => writeBackfillDaemonStatus(st, o));
  const writeHeartbeat = opts.writeHeartbeat || ((patch: Record<string, unknown>, o?: { force?: boolean }) => { writeBackfillHeartbeat(patch, o); return true; });
  const sleep = opts.sleep || ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pid = opts.pid ?? process.pid;

  const lock = acquire(lockPath);
  let stopped = false;
  let cycleCount = 0;
  let lastSummary: BackfillCycleSummary | null = null;
  const onStop = () => {
    stopped = true;
  };
  addListener('SIGINT', onStop);
  addListener('SIGTERM', onStop);

  try {
    /* eslint-disable no-await-in-loop */
    while (!stopped) {
      cycleCount += 1;
      const status: Record<string, unknown> & { completed_jobs: number; total_jobs: number } = {
        status: 'running',
        pid,
        cycle: cycleCount,
        total_jobs: 0,
        completed_jobs: 0,
        current_symbol: null,
        started_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      writeStatus(status, { force: true });
      writeHeartbeat({ state: 'running', next_run_at: null }, { force: true });

      lastSummary = await opts.cycle(cycleCount, {
        onJobsReady: (totalJobs: number) => {
          status.total_jobs = totalJobs;
          status.updated_at = new Date().toISOString();
          writeStatus(status, { force: true });
        },
        onPollStart: (job: BackfillJob, pacing: PacingInfo) => {
          status.current_symbol = job.symbol;
          status.last_poll_start = new Date().toISOString();
          status.last_poll_lane = pacing.lane;
          status.last_poll_wait_ms = pacing.wait_ms;
          status.polls_started = pacing.started;
          status.updated_at = new Date().toISOString();
          writeStatus(status);
        },
        onJobDone: (job: BackfillJob, outcome: unknown) => {
          const outcomeObj = typeof outcome === 'object' && outcome !== null ? (outcome as Record<string, unknown>) : null;
          const outcomeStr = typeof outcome === 'string' ? outcome : null;
          status.completed_jobs += 1;
          status.current_symbol = job.symbol;
          status.last_outcome = {
            ok: outcomeObj ? outcomeObj.ok === true : outcomeStr === 'ok',
            symbol: job.symbol,
            family: job.family,
            action: outcomeObj && outcomeObj.action ? String(outcomeObj.action).slice(0, 48) : outcomeStr,
            error_code: outcomeObj && outcomeObj.error ? errorCode(outcomeObj.error) : (outcomeStr && outcomeStr !== 'ok' ? outcomeStr : null),
          };
          status.updated_at = new Date().toISOString();
          writeStatus(status);
        },
      });

      if (once) {
        writeStatus({
          ...status,
          status: 'idle',
          completed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }, { force: true });
        writeHeartbeat({ state: lastSummary.errors === 0 ? 'healthy' : 'degraded', success: lastSummary.errors === 0 }, { force: true });
        break;
      }

      if (stopped) break;
      writeStatus({
        ...status,
        status: 'sleeping',
        next_run_at: new Date(Date.now() + intervalMs).toISOString(),
        updated_at: new Date().toISOString(),
      }, { force: true });
      await sleep(intervalMs);
    }
    /* eslint-enable no-await-in-loop */
    if (stopped) {
      writeStatus({
        status: 'stopped',
        pid,
        cycle: cycleCount,
        stopped_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }, { force: true });
      writeHeartbeat({ state: 'stopped', attempted: false, next_run_at: null }, { force: true });
    }
  } finally {
    removeListener('SIGINT', onStop);
    removeListener('SIGTERM', onStop);
    try { release(lockPath, lock); } catch (_) {}
  }

  return {
    ok: Boolean(lastSummary && lastSummary.errors === 0),
    stopped,
    summary: lastSummary,
  };
}

module.exports = {
  commandBackfillDaemon,
  commandStopBackfillDaemon,
  runBackfillDaemonLifecycle,
  stopBackfillDaemon,
  writeBackfillDaemonStatus,
  runBackfillCycle,
  buildJobUniverse,
  groupIntoLanes,
  decideAction,
  makeRealExecutor,
  makeRealRollup,
  configuredRollupTargets,
  DEEP_PLAN,
  ALL_FAMILIES,
  DEFAULT_DEEP_DAYS,
  INCREMENTAL_DAYS,
  LANE_CONCURRENCY,
  LANE_MAX_CONCURRENCY,
  createPollPacer,
  utcDayFloor,
  FAMILY_LANE,
  DAEMON_STATUS_PATH,
  writeDaemonStatus,
  writeBackfillHeartbeat,
  STATUS_FLUSH_INTERVAL_MS,
};

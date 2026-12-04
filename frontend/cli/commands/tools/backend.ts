const path = require('node:path');
const os = require('node:os');
const { spawnSync, spawn } = require('node:child_process');
const fs = require('node:fs');

const utils = require('../../lib/utils.ts');
const {
  printPayload,
  optionValue,
  numericOption,
  hasFlag,
  pageText,
  DEFAULT_SNAPSHOT,
  DEFAULT_QUALITY_REPORT,
  DEFAULT_HISTORY,
  DEFAULT_BACKTEST,
  BACKEND_CANDIDATES,
  currentPhaseLabel,
  get_Current_Universe_Symbols,
  get_Full_Universe_Symbols,
  isRichTerminal
} = utils;

const {
  familyFreshnessThresholdMs,
  readLatestTsRecord,
  readSnapshot,
  readTsIndex,
  validateSnapshot,
} = require('../../../../shared/lib/market/validation.js');
const { readCoverage } = require('../../../../shared/lib/market/coverage.ts');
const DEFAULT_TS_INDEX = path.join(utils.REPO_ROOT, 'storage', 'data', 'ts');

// Child modules
const {
  synthesizeDailyMacroBars,
  synthesizeFormulaSeries,
  summarizeCoverage,
  commonDateCount,
  noOverlapBlockers,
  commonDatesFor,
  focusedCorrelationError,
  renderCorrelationPreflightError,
  renderDroppedCorrelationSymbols,
  buildFocusedSnapshot,
  groupUniverseHierarchically,
  familyForSymbol,
  defaultCorrelationMethod,
  resolveCorrelationMethod,
  runBackendCorrelation,
} = require('./backend_correlation.ts');

const { reportSnapshotIntegrity, runBackendIntegrity } = require('./backend_integrity.ts');

const { sigmaPrediction, computeSigmaState, renderSigmaFrame, visualLineCount, runBackendVisualize } = require('./backend_visualize.ts');

const { findBackendBinary } = require('../../../../shared/lib/runtime/paths.js');
const { backendAvailable } = require('../../../../shared/lib/runtime/backend_bridge.js');

interface BackendCommandResult {
  available?: boolean;
  ok?: boolean;
  path?: string;
  exit_code?: number | null;
  error?: string;
  searched?: string[];
  stdout?: string;
  stderr?: string;
  [key: string]: unknown;
}

interface UniverseEntry {
  symbol?: string;
  records?: number;
  timeframes?: string[];
}

interface BackendUniversePayload {
  available?: boolean;
  error?: string;
  input?: string;
  entries?: UniverseEntry[];
  quality?: { rejected_records?: number };
}

interface BackendStatusPayload {
  available?: boolean;
  ok?: boolean;
  engine?: string;
  schema_version?: number;
  path?: string;
  status_scope?: string;
  snapshot?: { path?: string; exists?: boolean; bytes?: number };
  quality_report?: { path?: string; exists?: boolean; bytes?: number };
  error?: string;
}

interface BackendStatsPayload {
  ok?: boolean;
  error?: string;
  equity_source?: string | null;
  observations?: number;
  cumulative_return?: number | null;
  annualized_return?: number | null;
  volatility?: number | null;
  max_drawdown?: number | null;
  sharpe?: number | null;
  sortino?: number | null;
  calmar?: number | null;
  drawdown?: {
    peak_index?: number | null;
    trough_index?: number | null;
    recovery_index?: number | null;
    recovered?: boolean;
  };
}

/**
 * Locates the C++ backend binary among known candidate paths.
 */
function locateBackendBinary(): string | null {
  backendAvailable();
  return findBackendBinary() || BACKEND_CANDIDATES.find((candidate: string) => fs.existsSync(candidate)) || null;
}

/**
 * Runs a command against the C++ backend binary.
 */
function runBackendCommand(commandArgs: string[]): BackendCommandResult {
  const binary = locateBackendBinary();
  if (!binary) {
    return {
      available: false,
      ok: false,
      error: 'C++ backend executable not found',
      searched: BACKEND_CANDIDATES,
    };
  }

  const passedArgs = [...commandArgs];
  if (process.argv.includes('--verbose') && !passedArgs.includes('--verbose')) {
    passedArgs.push('--verbose');
  }

  const result = spawnSync(binary, passedArgs, {
    cwd: utils.REPO_ROOT,
    encoding: 'utf8',
    shell: false,
  });

  if (process.argv.includes('--verbose') && result.stderr) {
    process.stderr.write(result.stderr);
  }

  if (result.error) {
    return {
      available: true,
      ok: false,
      path: binary,
      error: result.error.message,
    };
  }

  try {
    const parsed = JSON.parse(result.stdout);
    const isOk = parsed.ok !== undefined ? parsed.ok : (result.status === 0 && !parsed.error);
    return {
      available: true,
      ok: isOk,
      path: binary,
      exit_code: result.status,
      ...parsed,
    };
  } catch (error: unknown) {
    return {
      available: true,
      ok: false,
      path: binary,
      exit_code: result.status,
      error: `Unable to parse backend JSON: ${error instanceof Error ? error.message : String(error)}`,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }
}

/**
 * Runs a backend command asynchronously, showing a spinner + progress bar while it executes.
 *
 * Progress math for correlation (N symbols):
 *   totalPairs = N(N-1)/2            — exact pair count (upper triangle only)
 *   Row i completes (N-1-i) pairs    — rows are front-loaded (most work first)
 *   Progress(row i) = Σⱼ₌₀ⁱ(N-1-j) / totalPairs
 *
 * The animation uses this triangular accumulation shape: fast early rows (many pairs),
 * slower late rows (fewer pairs) — matches the actual computation pattern.
 *
 * estimatedMs: total expected duration.
 * symCount: number of symbols (drives the triangular easing curve). 0 = generic linear ease.
 * onDuration: optional callback(actualMs) for adaptive timing calibration.
 */
async function runBackendCommandAsync(
  commandArgs: string[],
  label = 'Calculating',
  estimatedMs = 3000,
  symCount = 0,
  onDuration: ((actualMs: number) => void) | null = null
): Promise<BackendCommandResult> {
  void symCount;
  const binary = locateBackendBinary();
  if (!binary) {
    return { available: false, ok: false, error: 'C++ backend executable not found', searched: BACKEND_CANDIDATES };
  }

  const passedArgs = [...commandArgs];
  if (process.argv.includes('--verbose') && !passedArgs.includes('--verbose')) passedArgs.push('--verbose');

  const BAR_WIDTH = 20;
  const FRAMES = ['⠋','⠙','⠹','⠸','⠼','⠴','⠦','⠧','⠇','⠏'];
  let frame = 0;
  let intervalId: ReturnType<typeof setInterval> | null = null;
  const isTTY = process.stdout.isTTY;
  const startWall = Date.now();

  // Linear progress mapping: matches the O(N^2) work pattern of the C++ backend.
  // We assume constant pair-processing speed. Since estimatedMs is pair-calibrated,
  // this provides an accurate and efficient simulation of progress.
  const triangularRatio = (elapsed: number): number => {
    return Math.min(0.95, elapsed / estimatedMs);
  };

  const renderBar = (ratio: number): string => {
    const filled = Math.round(ratio * BAR_WIDTH);
    const empty = BAR_WIDTH - filled;
    const pct = Math.round(ratio * 100);
    const bar = '\x1b[32m' + '█'.repeat(filled) + '\x1b[90m' + '░'.repeat(empty) + '\x1b[0m';
    return `[${bar}] \x1b[1m${pct}%\x1b[0m`;
  };

  if (isTTY) {
    process.stdout.write('\x1b[?25l');
    const tick = () => {
      const elapsed = Date.now() - startWall;
      const ratio = triangularRatio(elapsed);
      const spinner = `\x1b[36m${FRAMES[frame % FRAMES.length]}\x1b[0m`;
      process.stdout.write(`\r${spinner} \x1b[1m${label}\x1b[0m ${renderBar(ratio)}\x1b[K`);
      frame++;
    };
    tick();
    intervalId = setInterval(tick, 50);
  }

  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    const child = spawn(binary, passedArgs, { cwd: utils.REPO_ROOT, shell: false });
    child.stdout.on('data', (d: Buffer | string) => { stdout += d; });
    child.stderr.on('data', (d: Buffer | string) => { stderr += d; });

    const finish = (code: number | null, errObj: Error | null) => {
      const actualMs = Date.now() - startWall;
      if (onDuration) onDuration(actualMs);
      if (process.argv.includes('--verbose') && stderr) process.stderr.write(stderr);

      const emit = () => {
        if (errObj) return resolve({ available: true, ok: false, path: binary, error: errObj.message });
        try {
          const parsed = JSON.parse(stdout);
          const isOk = parsed.ok !== undefined ? parsed.ok : (code === 0 && !parsed.error);
          resolve({ available: true, ok: isOk, path: binary, exit_code: code, ...parsed });
        } catch (e: unknown) {
          resolve({
            available: true,
            ok: false,
            path: binary,
            exit_code: code,
            error: `Unable to parse backend JSON: ${e instanceof Error ? e.message : String(e)}`,
            stdout,
            stderr,
          });
        }
      };

      if (intervalId) {
        clearInterval(intervalId);
        intervalId = null;
        if (isTTY) {
          // Determine success: no spawn error, exit code 0, and JSON ok !== false
          let success = !errObj && code === 0;
          if (success) {
            try { success = JSON.parse(stdout).ok !== false; } catch { /* unparseable = treat as fail */ success = false; }
          }
          const icon = success ? '\x1b[32m✔\x1b[0m' : '\x1b[31m✖\x1b[0m';
          const barStr = success ? renderBar(1) : renderBar(1).replace(/\x1b\[32m/g, '\x1b[31m');
          process.stdout.write(`\r${icon} \x1b[1m${label}\x1b[0m ${barStr}`);
          setTimeout(() => { process.stdout.write('\r\x1b[K\x1b[?25h'); emit(); }, 120);
          return;
        }
      }
      emit();
    };

    child.on('close', (code: number | null) => finish(code, null));
    child.on('error', (err: Error) => finish(null, err));
  });
}

function runBackendStatus(args: string[] = []) {
  return runBackendCommand([
    'status',
    '--snapshot',
    optionValue(args, '--input', DEFAULT_SNAPSHOT),
    '--quality',
    optionValue(args, '--quality-report', DEFAULT_QUALITY_REPORT),
    '--json',
  ]);
}

function runBackendStats(args: string[] = []) {
  let equityCsv = optionValue(args, '--equity', null);
  let equitySource = equityCsv ? 'argument' : null;
  if (!equityCsv) {
    const inputPath = optionValue(args, '--input', DEFAULT_BACKTEST);
    try {
      const backtest = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
      if (backtest && backtest.equity_curve && Array.isArray(backtest.equity_curve)) {
        equityCsv = backtest.equity_curve.map((point: { equity: number }) => (point.equity * 100).toFixed(2)).join(',');
        equitySource = inputPath;
      }
    } catch (e) {
      // Ignored
    }
  }
  if (!equityCsv) {
    return {
      available: Boolean(locateBackendBinary()),
      ok: false,
      type: 'backend_stats',
      engine: 'sovereign_cli_frontend',
      schema_version: 1,
      error: 'No equity curve found. Run a backtest first or pass --equity explicitly.',
    };
  }

  const payload = runBackendCommand([
    'stats',
    '--equity',
    equityCsv,
    '--json',
  ]);
  return {
    equity_source: equitySource,
    ...payload,
  };
}

function runBackendPortfolio(args: string[] = []) {
  return runBackendCommand([
    'portfolio',
    '--cash',
    optionValue(args, '--cash', '10000.0'),
    '--positions',
    optionValue(args, '--positions', ''),
    '--json',
  ]);
}

function buildCanonicalDataSummary(symbol: string, timeframe: string, tsDir = DEFAULT_TS_INDEX) {
  const displayInput = tsDir === DEFAULT_TS_INDEX ? 'storage/data/ts' : tsDir;
  let latest;
  try {
    latest = readLatestTsRecord(tsDir, symbol, timeframe);
  } catch (_) {
    return {
      available: true,
      ok: false,
      type: 'market_data_summary',
      engine: 'sovereign_cli_frontend',
      schema_version: 1,
      source: 'canonical_ts_index',
      input: displayInput,
      error_code: 'canonical_data_invalid',
      error: 'canonical time-series data failed integrity validation',
    };
  }

  const coverage = readCoverage(tsDir, symbol, timeframe);
  if (!latest) {
    return {
      available: true,
      ok: false,
      type: 'market_data_summary',
      engine: 'sovereign_cli_frontend',
      schema_version: 1,
      source: 'canonical_ts_index',
      input: displayInput,
      error_code: 'canonical_data_missing',
      error: 'canonical time-series data is missing',
      summary: {
        symbol,
        timeframe,
        bars: 0,
        first_timestamp: null,
        last_timestamp: null,
        first_close: null,
        last_close: null,
        min_close: null,
        max_close: null,
        total_volume: null,
        summary_scope: 'coverage_and_latest',
      },
      quality: {
        rejected_records: 0,
        usable_records: 0,
        stale_records: 0,
        provider_errors: 0,
      },
      records: [],
    };
  }

  const record = latest.record;
  const observedMs = Date.parse(record.timestamp);
  const ageMs = Number.isFinite(observedMs) ? Math.max(0, Date.now() - observedMs) : null;
  const freshnessThresholdMs = familyFreshnessThresholdMs({
    family: record.family,
    timeframe,
  });
  const freshnessState = ageMs !== null && Number.isFinite(freshnessThresholdMs)
    ? ageMs <= freshnessThresholdMs / 2
      ? 'fresh'
      : ageMs <= freshnessThresholdMs
        ? 'delayed'
        : 'stale'
    : 'invalid';
  const firstTimestamp = Number.isFinite(coverage.firstBarMs)
    ? new Date(coverage.firstBarMs).toISOString()
    : null;
  const bars = Number.isInteger(latest.recordCount)
    ? latest.recordCount
    : Number(coverage.count || 0);
  return {
    available: true,
    ok: true,
    type: 'market_data_summary',
    engine: 'sovereign_cli_frontend',
    schema_version: 1,
    source: 'canonical_ts_index',
    input: displayInput,
    summary: {
      symbol,
      timeframe,
      bars,
      first_timestamp: firstTimestamp,
      last_timestamp: record.timestamp,
      // Range-wide close/volume statistics require materializing history.
      // Keep the default path constant-memory and expose only verified facts.
      first_close: null,
      last_close: record.close,
      min_close: null,
      max_close: null,
      total_volume: null,
      summary_scope: 'coverage_and_latest',
      latest_age_ms: ageMs,
      freshness_threshold_ms: freshnessThresholdMs,
      freshness_state: freshnessState,
    },
    quality: {
      rejected_records: 0,
      usable_records: bars,
      stale_records: null,
      provider_errors: 0,
    },
    records: [record],
  };
}

async function runBackendDataSummary(args: string[] = []) {
  let symbol = optionValue(args, '--symbol', null);

  if (!symbol && utils.isRichTerminal()) {
    const { promptSelect } = require('../../../tui/engine/engine.ts');
    const rawUniverse = await get_Full_Universe_Symbols();
    const groups = groupUniverseHierarchically(rawUniverse);

    const choices: Array<{ label: string; value: string; category: string }> = [];
    Object.keys(groups).sort().forEach(category => {
      const sectors = groups[category];
      Object.keys(sectors).sort().forEach(sector => {
        choices.push({
          label: `Sector: ${sector.charAt(0).toUpperCase() + sector.slice(1).replace(/_/g, ' ')}`,
          value: `__SECTOR_HEADER:${category}:${sector}`,
          category
        });

        sectors[sector].sort().forEach((symEntry: { symbol: string }) => {
          choices.push({
            label: `  ${symEntry.symbol}`,
            value: symEntry.symbol,
            category
          });
        });
      });
    });

    console.log(`\n\x1b[1;36mData Summary\x1b[0m`);
    const selected = await promptSelect('Select asset to inspect:', choices);
    if (!selected || selected.startsWith('__SECTOR_HEADER:')) {
      return { ok: false, error: 'User cancelled or selected a header' };
    }
    symbol = selected;
  }

  const timeframe = optionValue(args, '--timeframe', '1d');
  const universe = await get_Full_Universe_Symbols();
  const resolved = utils.resolveSymbols([symbol || 'AAPL'], universe)[0];

  const userInput = optionValue(args, '--input', null);
  if (!userInput) {
    return buildCanonicalDataSummary(resolved, timeframe);
  }
  let inputPath = userInput || DEFAULT_HISTORY;
  let tmpSnapshot = null;

  if (!userInput) {
    const focused = buildFocusedSnapshot(new Set([resolved]), timeframe, universe, process.argv.includes('--verbose'));
    if (focused) {
      tmpSnapshot = focused.tmpPath;
      inputPath = tmpSnapshot;
    }
  }

  const result = runBackendCommand([
    'data',
    'summary',
    '--symbol',
    resolved,
    '--timeframe',
    timeframe,
    '--input',
    inputPath,
    '--max-bars',
    optionValue(args, '--max-bars', '0'),
    '--json',
  ]);

  if (tmpSnapshot) try { fs.unlinkSync(tmpSnapshot); } catch (_) {}
  return result;
}

function runBackendUniverse(args: string[] = []) {
  return runBackendCommand([
    'universe',
    '--input',
    optionValue(args, '--input', DEFAULT_HISTORY),
    '--max-entries',
    optionValue(args, '--max-entries', '0'),
    '--json',
  ]);
}

function summarizeUniverseTimeframes(entries: UniverseEntry[] = []): string[] {
  const counts = new Map<string, number>();
  entries.forEach((entry: UniverseEntry) => {
    (entry.timeframes || []).forEach((timeframe: string) => {
      counts.set(timeframe, (counts.get(timeframe) || 0) + 1);
    });
  });
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([timeframe, count]) => `${timeframe}:${count}`);
}

function renderBackendUniverse(payload: BackendUniversePayload = {}): string {
  if (!payload || payload.available === false) {
    return `Backend universe unavailable: ${payload?.error || 'backend executable not found'}`;
  }

  const entries = Array.isArray(payload.entries) ? payload.entries : [];
  const timeframeSummary = summarizeUniverseTimeframes(entries);
  const totalRecords = entries.reduce((sum: number, entry: UniverseEntry) => sum + Number(entry.records || 0), 0);
  const lines = [
    '\x1b[1;36mBackend Universe\x1b[0m',
    '\x1b[90m' + '='.repeat(80) + '\x1b[0m',
    `  Source: ${payload.input || 'unknown'}`,
    `  Symbols: ${entries.length} | Records: ${totalRecords} | Rejected: ${payload.quality?.rejected_records ?? 0}`,
    `  Timeframes: ${timeframeSummary.length > 0 ? timeframeSummary.join('  ') : 'none detected'}`,
    '',
    '  Inventory',
  ];

  entries.slice(0, 12).forEach((entry: UniverseEntry, index: number) => {
    const tfLabel = (entry.timeframes || []).join(', ') || 'n/a';
    lines.push(`    ${String(index + 1).padStart(2)}. ${String(entry.symbol || 'unknown').padEnd(12)} ${String(entry.records || 0).padStart(7)} records   [${tfLabel}]`);
  });

  if (entries.length > 12) {
    lines.push(`    ... ${entries.length - 12} more symbols`);
  }

  lines.push('');
  lines.push('\x1b[90mUse `backend integrity` for freshness and readiness; universe is inventory only.\x1b[0m');
  return lines.join('\n');
}

function runBackendIndicators(args: string[] = []) {
  const symbol = optionValue(args, '--symbol', 'AAPL');
  const timeframe = optionValue(args, '--timeframe', '1d');
  const input = optionValue(args, '--input', DEFAULT_HISTORY);
  const maxBars = optionValue(args, '--max-bars', '0');
  const showLast = optionValue(args, '--show-last', '5');

  const indicatorArgs: string[] = [
    'indicators',
    '--symbol', symbol,
    '--timeframe', timeframe,
    '--input', input,
    '--max-bars', maxBars,
    '--show-last', showLast,
    '--json'
  ];

  // Load params from configs/trading/indicator_config.yaml
  try {
    const configPath = path.join(utils.REPO_ROOT, 'configs', 'trading', 'indicator_config.yaml');
    if (fs.existsSync(configPath)) {
      const content = fs.readFileSync(configPath, 'utf8');

      const mapping = {
        'kalman_q': /process_noise:\s*([\d.]+)/,
        'kalman_r': /measurement_noise:\s*([\d.]+)/,
        'rsi_period': /rsi:[\s\S]*?period:\s*(\d+)/,
        'macd_fast': /macd:[\s\S]*?fast:\s*(\d+)/,
        'macd_slow': /macd:[\s\S]*?slow:\s*(\d+)/,
        'vol_period': /volatility:[\s\S]*?period:\s*(\d+)/,
        'bb_period': /bollinger:[\s\S]*?period:\s*(\d+)/,
        'atr_period': /atr:[\s\S]*?period:\s*(\d+)/,
        'stoch_period': /stochastic:[\s\S]*?period:\s*(\d+)/,
        'stoch_signal': /stochastic:[\s\S]*?signal:\s*(\d+)/,
        'ret_fast': /returns:[\s\S]*?fast:\s*(\d+)/,
        'ret_slow': /returns:[\s\S]*?slow:\s*(\d+)/,
        'sma_slow': /sma:[\s\S]*?slow:\s*(\d+)/
      };

      for (const [key, regex] of Object.entries(mapping)) {
        const match = content.match(regex);
        if (match && match[1]) {
          const flag = '--' + key.replace(/_/g, '-');
          if (!args.includes(flag)) {
            indicatorArgs.push(flag, match[1]);
          }
        }
      }
    }
  } catch (e) {
    // Fallback to defaults in C++ if YAML read fails
  }

  // Add any explicit overrides from CLI
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg && arg.startsWith('--') && !['--symbol', '--timeframe', '--input', '--max-bars', '--show-last'].includes(arg)) {
      const nextArg = args[i + 1];
      if (nextArg !== undefined && !nextArg.startsWith('--')) {
         indicatorArgs.push(arg, nextArg);
         i++;
      }
    }
  }

  return runBackendCommand(indicatorArgs);
}

/**
 * Runs a performance benchmark on the backend.
 */
function runBackendBenchmark(args: string[] = []) {
  const iterations = numericOption(args, '--iterations', 10);
  const cmd = args[0] || 'status';

  const availability = backendAvailability();
  if (!availability.available) {
    return {
      ok: false,
      error: 'Backend binary not found. Cannot run benchmark.',
      searched: BACKEND_CANDIDATES
    };
  }

  console.log(`[BENCHMARK] Running ${iterations} iterations of backend '${cmd}'...`);

  const startTotal = process.hrtime.bigint();
  const times: number[] = [];

  for (let i = 0; i < iterations; i++) {
    const start = process.hrtime.bigint();
    runBackendCommand([cmd, '--json']);
    const end = process.hrtime.bigint();
    times.push(Number(end - start) / 1000000); // Convert to ms
  }

  const endTotal = process.hrtime.bigint();
  const totalDuration = Number(endTotal - startTotal) / 1000000;
  const avg = times.reduce((a, b) => a + b, 0) / iterations;
  const min = Math.min(...times);
  const max = Math.max(...times);

  return {
    ok: true,
    type: 'backend_benchmark',
    path: availability.path,
    command: cmd,
    iterations,
    total_ms: totalDuration.toFixed(2),
    average_ms: avg.toFixed(2),
    min_ms: min.toFixed(2),
    max_ms: max.toFixed(2),
    samples: times.map(t => t.toFixed(2))
  };
}

function backendAvailability() {
  for (const candidate of BACKEND_CANDIDATES) {
    if (fs.existsSync(candidate)) return { available: true, path: candidate };
  }
  return { available: false, path: null };
}

function renderBackendStatus(payload: BackendStatusPayload): string {
  const line = '-'.repeat(72);
  const lines = [`\n=== BACKEND RUNTIME STATUS ===`];
  
  if (!payload.available) {
    lines.push(`Status:  MISSING (Executable not found)`);
    return lines.join('\n');
  }

  lines.push(`Status:  ${payload.ok ? 'OK' : 'ERROR'}`);
  lines.push(`Engine:  ${payload.engine || 'unknown'} (schema v${payload.schema_version || 1})`);
  lines.push(`Path:    ${payload.path || 'unknown'}`);
  lines.push(`Scope:   ${payload.status_scope || 'unknown'}`);
  
  if (payload.snapshot) {
    const s = payload.snapshot;
    lines.push(`\n[SNAPSHOT]`);
    lines.push(`  Path:   ${s.path}`);
    lines.push(`  Status: ${s.exists ? `Found (${((s.bytes ?? 0)/1024).toFixed(1)} KB)` : 'MISSING'}`);
  }

  if (payload.quality_report) {
    const q = payload.quality_report;
    lines.push(`\n[QUALITY REPORT]`);
    lines.push(`  Path:   ${q.path}`);
    lines.push(`  Status: ${q.exists ? `Found (${((q.bytes ?? 0)/1024).toFixed(1)} KB)` : 'MISSING'}`);
  }

  if (payload.error) {
    lines.push(`\n[ERROR] ${payload.error}`);
  }

  lines.push(`\n${line}`);
  return lines.join('\n');
}

function renderBackendStats(payload: BackendStatsPayload): string {
  const line = '-'.repeat(72);
  const lines = [`\n=== PERFORMANCE STATS ===`];
  
  if (!payload.ok) {
    lines.push(`[ERROR] ${payload.error || 'Failed to compute stats'}`);
    return lines.join('\n');
  }

  lines.push(`Source:        ${payload.equity_source || 'unknown'}`);
  lines.push(`Observations:  ${payload.observations || 0}`);
  
  const toPct = (val: number | null | undefined) => val != null ? (val * 100).toFixed(2) + '%' : 'N/A';
  const toNum = (val: number | null | undefined) => val != null ? val.toFixed(3) : 'N/A';

  lines.push(`\n[METRICS]`);
  lines.push(`  Cumulative Return: ${toPct(payload.cumulative_return)}`);
  lines.push(`  Annualized Return: ${toPct(payload.annualized_return)}`);
  lines.push(`  Volatility:        ${toPct(payload.volatility)}`);
  lines.push(`  Max Drawdown:      ${toPct(payload.max_drawdown)}`);
  lines.push(`  Sharpe Ratio:      ${toNum(payload.sharpe)}`);
  lines.push(`  Sortino Ratio:     ${toNum(payload.sortino)}`);
  lines.push(`  Calmar Ratio:      ${toNum(payload.calmar)}`);

  if (payload.drawdown && payload.drawdown.peak_index != null) {
    lines.push(`\n[DRAWDOWN EVENTS]`);
    lines.push(`  Peak Index:     ${payload.drawdown.peak_index}`);
    lines.push(`  Trough Index:   ${payload.drawdown.trough_index}`);
    lines.push(`  Recovery Index: ${payload.drawdown.recovery_index || 'none'}`);
    lines.push(`  Recovered:      ${payload.drawdown.recovered ? 'Yes' : 'No'}`);
  }

  lines.push(`\n${line}`);
  return lines.join('\n');
}

const { runBackendChart } = require('./backend_chart.ts');

async function runBackendVolatilitySmile(args: string[] = []) {
  const currency = optionValue(args, '--currency', 'BTC');
  const { getDefaultAnalyticsEngine } = require('../../../../shared/lib/storage/sqlite_analytics.ts');
  const db = getDefaultAnalyticsEngine();
  const records = db.getVolatilitySmile(currency);
  return {
    ok: true,
    currency,
    records,
  };
}

async function runBackendNetGreeks(args: string[] = []) {
  const currency = optionValue(args, '--currency', 'BTC');
  const { getDefaultAnalyticsEngine } = require('../../../../shared/lib/storage/sqlite_analytics.ts');
  const db = getDefaultAnalyticsEngine();
  const greeks = db.getNetGreekExposure(currency);
  return {
    ok: true,
    currency,
    greeks,
  };
}

async function runBackendOptionsBotRunner(args: string[] = []) {
  const { runOptionsBotCycle } = require('../strategies/options_bot_runner.js');
  const currency = optionValue(args, '--currency', 'BTC');
  const maxGamma = numericOption(args, '--max-gamma', 50.0);
  const maxVega = numericOption(args, '--max-vega', 10000.0);
  const maxDelta = numericOption(args, '--max-delta', 5.0);
  const dryRun = hasFlag(args, '--dry-run');
  return runOptionsBotCycle({ currency, maxGamma, maxVega, maxDelta, dryRun });
}

async function runBackendPolymarketBundle(args: string[] = []) {
  const { detectSumToOneArbitrage } = require('../../../../shared/lib/strategy/polymarket_clob_model.js');
  require('ts-node').register({
    transpileOnly: true,
    skipProject: true,
    experimentalResolver: true,
    compilerOptions: { module: 'CommonJS', moduleResolution: 'node', target: 'ES2020', esModuleInterop: true },
  });
  const { PolymarketAdapter } = require('../../../../backend/execution/src/adapters/polymarket_adapter.ts');

  const shares = numericOption(args, '--shares', 10);
  const dryRun = !hasFlag(args, '--live') || hasFlag(args, '--dry-run');
  const rawOutcomes = optionValue(args, '--outcomes', 'Candidate A:0.32,Candidate B:0.34,Candidate C:0.28');

  const outcomes = rawOutcomes.split(',').map((item: string, idx: number) => {
    const [name, priceStr] = item.split(':');
    const price = Number(priceStr ?? 0.33);
    return {
      outcomeId: `out-${idx + 1}`,
      name: (name || `Outcome ${idx + 1}`).trim(),
      tokenId: `token-${idx + 1}`,
      bestAsk: price,
      price,
    };
  });

  const arb = detectSumToOneArbitrage(outcomes, { targetShares: shares });
  let executionResult = null;

  if (arb.hasArbitrage && !dryRun) {
    const adapter = new PolymarketAdapter({ simulateIfMissingCredentials: true });
    const orders = arb.legs.map((leg: { tokenId: string; filledShares: number; vwap: number }) => ({
      instrumentId: leg.tokenId,
      side: 'buy',
      quantity: leg.filledShares,
      price: leg.vwap,
      type: 'limit',
    }));
    executionResult = await adapter.placeMultiOutcomeBundleOrder(orders);
  }

  return {
    ok: true,
    outcomesCount: outcomes.length,
    shares,
    arbitrage: arb,
    executionResult,
    dryRun,
  };
}

async function commandBackend(args: string[]): Promise<number> {
  const subcommand = args[0] || 'status';

  const subcommands: Record<string, (a: string[]) => any> = {
    status: (a: string[]) => runBackendStatus(a),
    chart: (a: string[]) => runBackendChart(a),
    stats: (a: string[]) => runBackendStats(a),
    portfolio: (a: string[]) => runBackendPortfolio(a),
    correlation: (a: string[]) => runBackendCorrelation(a),
    visualize: (a: string[]) => runBackendVisualize(a),
    smile: (a: string[]) => runBackendVolatilitySmile(a),
    'volatility-smile': (a: string[]) => runBackendVolatilitySmile(a),
    greeks: (a: string[]) => runBackendNetGreeks(a),
    'net-greeks': (a: string[]) => runBackendNetGreeks(a),
    'options-bot': (a: string[]) => runBackendOptionsBotRunner(a),
    'options-bot-runner': (a: string[]) => runBackendOptionsBotRunner(a),
    'polymarket-bundle': (a: string[]) => runBackendPolymarketBundle(a),
    universe: (a: string[]) => runBackendUniverse(a),
    integrity: (a: string[]) => runBackendIntegrity(a),
    benchmark: (a: string[]) => runBackendBenchmark(a),
    indicators: (a: string[]) => runBackendIndicators(a),
    data: (a: string[]) => {
      const nested = a[0] || 'summary';
      if (nested !== 'summary') throw new Error(`Unsupported backend data command: ${nested}`);
      return runBackendDataSummary(a.slice(1));
    }
  };

  const handler = subcommands[subcommand];
  if (!handler) {
    printPayload({ error: `Unsupported backend command: ${subcommand}` }, args);
    return 1;
  }

  try {
    const payload = await handler(args.slice(1));

    if ((subcommand === 'smile' || subcommand === 'volatility-smile') && !hasFlag(args, '--json')) {
      const { renderVolatilitySmile } = require('../../../tui/visualizations.ts');
      console.log(renderVolatilitySmile(payload.records));
      return 0;
    }

    if ((subcommand === 'greeks' || subcommand === 'net-greeks') && !hasFlag(args, '--json')) {
      const { renderNetGreeksTable } = require('../../../tui/visualizations.ts');
      console.log(renderNetGreeksTable(payload.greeks));
      return 0;
    }

    if (subcommand === 'status' && !hasFlag(args, '--json')) {
        console.log(renderBackendStatus(payload));
        return payload.available !== false && payload.ok ? 0 : 1;
    }

    if (subcommand === 'stats' && !hasFlag(args, '--json')) {
        console.log(renderBackendStats(payload));
        return payload.available !== false && payload.ok ? 0 : 1;
    }

    if (subcommand === 'correlation' && payload.ok && !hasFlag(args, '--json')) {
        const { renderCorrelationHeatmap } = require('../../../tui/index.ts');
        if (Array.isArray(payload._droppedSymbols) && payload._droppedSymbols.length > 0) {
          console.log(renderDroppedCorrelationSymbols(payload._droppedSymbols));
        }
        console.log('\n' + renderCorrelationHeatmap(payload.labels, payload.values, payload._lastPrices || {}, {
          method: payload.method,
          transform: payload.transform,
          note: payload._fxNote
        }));
        return 0;
    }

    if (subcommand === 'correlation' && !payload.ok && payload.engine === 'sovereign_cli_preflight' && !hasFlag(args, '--json')) {
        console.error(renderCorrelationPreflightError(payload));
        return 1;
    }

    if (subcommand === 'integrity' && !hasFlag(args, '--json')) {
        return payload.ok ? 0 : 1; // report already printed inside runBackendIntegrity
    }

    if (subcommand === 'universe' && !hasFlag(args, '--json')) {
        pageText(renderBackendUniverse(payload), args);
        return payload.available !== false && payload.ok ? 0 : 1;
    }

    if (subcommand === 'visualize' && !hasFlag(args, '--json')) {
        if (!payload.ok) console.error(`\x1b[1;31m[ERROR] ${payload.error}\x1b[0m`);
        return payload.ok ? 0 : 1;
    }

    printPayload(payload, args);

    // Extend data summary into correlation analysis
    if (subcommand === 'data' && payload.ok && !hasFlag(args, '--json') && utils.isRichTerminal()) {
      const { promptConfirm } = require('../../../tui/engine/engine.ts');
      const extend = await promptConfirm('Extend to correlation analysis?');
      if (extend) {
        // Backend nests it: { type:'market_data_summary', summary:{ symbol, ... } }
        const primarySymbol = payload.summary?.symbol || optionValue(args, '--symbol', null);
        // Mirror data summary's window so both commands analyse the same quote range.
        // payload.summary.bars is the actual bar count C++ used — use that as max-bars.
        const corrArgs = [];
        const tf = optionValue(args, '--timeframe', null);
        const inp = optionValue(args, '--input', null);
        const mb = optionValue(args, '--max-bars', null);
        if (tf) corrArgs.push('--timeframe', tf);
        if (inp) corrArgs.push('--input', inp);
        // Prefer the resolved bar count from the summary response; fall back to the CLI arg.
        const summaryBars = payload.summary?.bars;
        const effectiveBars = summaryBars != null ? String(summaryBars) : (mb || '0');
        corrArgs.push('--max-bars', effectiveBars);
        const corrPayload = await runBackendCorrelation(corrArgs, primarySymbol);
        if (corrPayload.ok) {
          const { renderCorrelationHeatmap } = require('../../../tui/index.ts');
          console.log('\n' + renderCorrelationHeatmap(corrPayload.labels, corrPayload.values, corrPayload._lastPrices || {}, {
            method: corrPayload.method,
            transform: corrPayload.transform,
            note: corrPayload._fxNote
          }));
        } else {
          printPayload(corrPayload, args);
        }
      }
    }

    return payload.available !== false && payload.ok ? 0 : 1;
  } catch (e: unknown) {
    printPayload({ error: e instanceof Error ? e.message : String(e) }, args);
    return 1;
  }
}

module.exports = {
  locateBackendBinary,
  runBackendCommand,
  runBackendStatus,
  runBackendStats,
  runBackendPortfolio,
  buildCanonicalDataSummary,
  runBackendDataSummary,
  runBackendCorrelation,
  defaultCorrelationMethod,
  resolveCorrelationMethod,
  renderBackendUniverse,
  runBackendUniverse,
  runBackendIndicators,
  reportSnapshotIntegrity,
  runBackendIntegrity,
  backendAvailability,
  commandBackend,
  // Expose async runner for child modules that lazy-require it
  runBackendCommandAsync,
  _test: {
    buildFocusedSnapshot,
    renderCorrelationPreflightError,
    summarizeCoverage,
    noOverlapBlockers,
  }
};

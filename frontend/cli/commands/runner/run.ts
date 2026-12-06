'use strict';

const { startLoop, stopLoop, getStatus, installShutdownHandlers } = require('../../../../backend/services/runtime/run_loop.ts');
const { featureGate, loadRuntimeSettings } = require('../../../../backend/services/runtime/runtime.ts');
const { resolveBotInterval } = require('../../../../backend/services/runtime/interval_policy.ts');
const utils = require('../../lib/utils.ts');
const { hasFlag, numericOption, optionValue, printPayload } = utils;
const { promptSelect, promptText, promptConfirm } = require('../../../tui/index.ts');

interface RunLoopTick {
  iteration: number;
}

type LoopStarter = (
  name: string,
  fn: (tick: RunLoopTick) => Promise<unknown>,
  intervalMs: number,
  opts?: { continueOnError?: boolean },
) => unknown;

interface RunPaperLoopOptions {
  once?: boolean;
  passes?: number;
  strategy?: string;
  sizingMode?: string | null;
  size?: string | number | null;
  stopPrice?: string | number | null;
  maxPositionUsd?: string | number | null;
  minTrustScore?: number;
  paperMaxNotional?: number | null;
  paperDailyMaxNotional?: number | null;
  allowedTimeframes?: string | null;
  settings?: Record<string, any>;
  args?: string[];
  startLoop?: LoopStarter;
  stopLoop?: (name: string) => unknown;
  waitForShutdown?: boolean;
  runAutomatedStrategies?: (args: string[]) => Promise<unknown>;
  commandPolymarket?: (args: string[]) => Promise<unknown>;
  checkAndCloseResolvedPositions?: () => Promise<{ closed: unknown[] }>;
}

// What: Normalizes one-shot runner return values into a process exit code.
// Does: Preserves non-zero numeric codes and maps `{ ok: false }` payloads to exit code 1.
// Why: Without explicit propagation, `--once` loops always return 0 even when the underlying gateway or strategy pass fails.
function resolveOneShotExitCode(result: unknown): number {
  if (typeof result === 'number') return result;
  if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) return 1;
  return 0;
}

function resolveFinitePasses(opts: RunPaperLoopOptions): number {
  const fromArgs = Array.isArray(opts.args) && opts.args.includes('--passes')
    ? numericOption(opts.args, '--passes', 0)
    : 0;
  const raw = opts.passes ?? fromArgs ?? 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

// What: Shared bounded/persistent runner loop helper.
// Does: Wraps startLoop with optional finite --passes termination, stopping the loop handle and resolving cleanly once target iterations complete.
// Why: Without explicit stopLoop + promise completion for --passes N, paper bot invocations hang forever on an unresolved promise and leaked interval timer.
async function runManagedLoop(
  loopName: string,
  fn: (tick: RunLoopTick) => Promise<unknown>,
  intervalMs: number,
  opts: RunPaperLoopOptions,
): Promise<number> {
  const maxPasses = resolveFinitePasses(opts);
  const start = opts.startLoop || startLoop;
  const stop = opts.stopLoop || stopLoop;
  let resolveDone: (() => void) | null = null;
  const donePromise = maxPasses > 0
    ? new Promise<void>((resolve) => {
        resolveDone = resolve;
      })
    : null;
  let loopHandle: { stop?: () => void } | unknown = null;

  loopHandle = start(loopName, async (tick: RunLoopTick) => {
    try {
      return await fn(tick);
    } finally {
      if (maxPasses > 0 && tick.iteration >= maxPasses) {
        setImmediate(() => {
          if (loopHandle && typeof (loopHandle as { stop?: () => void }).stop === 'function') {
            (loopHandle as { stop: () => void }).stop();
          }
          stop(loopName);
          if (resolveDone) resolveDone();
        });
      }
    }
  }, intervalMs, { continueOnError: true });

  if (donePromise) {
    await donePromise;
    return 0;
  }
  if (opts.waitForShutdown !== false) await new Promise(() => {});
  return 0;
}

async function runBackfillLoop(intervalMin: number, opts: { once?: boolean } = {}) {
  const { commandMassBackfill } = require('../data/data.ts');
  const effectiveIntervalMin = Math.max(1, Number(intervalMin) || 1440);
  const intervalMs = effectiveIntervalMin * 60 * 1000;

  if (opts.once) {
    console.log('[run backfill] Running one-shot backfill...');
    await commandMassBackfill(['--days', '7', '--concurrency', '3']);
    return 0;
  }

  installShutdownHandlers();
  console.log(`[run backfill] Starting loop every ${effectiveIntervalMin} min. Ctrl+C to stop.`);

  startLoop('backfill', async ({ iteration }: RunLoopTick) => {
    console.log(`[backfill] #${iteration} — ${new Date().toISOString()}`);
    await commandMassBackfill(['--days', '7', '--concurrency', '3']);
  }, intervalMs, { continueOnError: true });

  // Block indefinitely; shutdown handlers handle exit
  await new Promise(() => {});
  return 0;
}

function resolvePaperBotInterval(intervalMin: number | null | undefined, settings?: Record<string, any>) {
  return resolveBotInterval({ requestedMinutes: intervalMin, settings });
}

function buildPaperRunArgs(options: RunPaperLoopOptions = {}) {
  const args = ['paper-run', '--strategy', options.strategy || 'low_prob_dip', '--json'];
  const mappings: Array<[string, string | number | null | undefined]> = [
    ['--sizing-mode', options.sizingMode],
    ['--size', options.size],
    ['--stop-price', options.stopPrice],
    ['--max-position-usd', options.maxPositionUsd],
  ];
  for (const [flag, value] of mappings) {
    if (value !== undefined && value !== null && value !== '') args.push(flag, String(value));
  }
  return args;
}

function buildAlpacaPaperStrategyArgs(options: RunPaperLoopOptions = {}) {
  const args = [
    '--once',
    '--paper-provider',
    '--passes', '0',
    '--min-trust-score', String(options.minTrustScore || 70),
  ];
  if (options.paperMaxNotional) {
    args.push('--paper-max-notional', String(options.paperMaxNotional));
  }
  if (options.paperDailyMaxNotional) {
    args.push('--paper-daily-max-notional', String(options.paperDailyMaxNotional));
  }
  if (options.allowedTimeframes) {
    args.push('--allowed-timeframes', String(options.allowedTimeframes));
  }
  return args;
}

function buildMt5StrategyArgs(options: RunPaperLoopOptions = {}) {
  const args = [
    '--once',
    '--broker', 'mt5',
    '--passes', '0',
    '--min-trust-score', String(options.minTrustScore || 65),
  ];
  if (options.allowedTimeframes) {
    args.push('--allowed-timeframes', String(options.allowedTimeframes));
  }
  return args;
}

async function runPaperBotLoop(intervalMin: number | null | undefined, opts: RunPaperLoopOptions = {}) {
  const intervalPolicy = resolvePaperBotInterval(intervalMin, opts.settings);
  const effectiveIntervalMin = intervalPolicy.effective_interval_min;
  const runPolymarket = opts.commandPolymarket || require('../trade/trade.ts').commandPolymarket;
  const closeResolved = opts.checkAndCloseResolvedPositions
    || require('../../../../backend/execution/src/polymarket/index.ts').checkAndCloseResolvedPositions;
  const intervalMs = effectiveIntervalMin * 60 * 1000;
  const strategy = opts.strategy || 'low_prob_dip';
  const paperArgs = buildPaperRunArgs({ ...opts, strategy });

  const initialGate = featureGate('bot_autopilot', { settings: opts.settings, surface: 'Paper bot loop' });

  if (opts.once) {
    if (!initialGate.ok) {
      printPayload({ ok: false, type: 'feature_gate', feature_flag: initialGate.flag, reason: initialGate.reason, hint: initialGate.hint }, opts.args || []);
      return 1;
    }
    console.log('[run bot paper] Running one-shot paper cycle...');
    const closed = await closeResolved();
    if (closed.closed.length > 0) console.log(`[paper_bot] Auto-closed ${closed.closed.length} resolved position(s)`);
    const result = await runPolymarket(paperArgs);
    return resolveOneShotExitCode(result);
  }

  installShutdownHandlers();
  if (!initialGate.ok) {
    console.log(`[run bot paper] Notice: bot_autopilot feature flag is disabled (${initialGate.reason}). Starting dormant loop waiting for enablement. Ctrl+C to stop.`);
  } else {
    console.log(`[run bot paper] Starting Polymarket paper bot every ${effectiveIntervalMin} min (global=${intervalPolicy.global_minimum_min} personal=${intervalPolicy.personal_interval_min} admin=${intervalPolicy.admin_minimum_min}). Ctrl+C to stop.`);
  }

  return runManagedLoop('paper_bot', async ({ iteration }: RunLoopTick) => {
    const currentSettings = opts.settings || loadRuntimeSettings();
    const currentGate = featureGate('bot_autopilot', { settings: currentSettings, surface: 'Paper bot loop' });
    if (!currentGate.ok) {
      console.log(`[paper_bot] #${iteration} — dormant (bot_autopilot flag is disabled)`);
      return;
    }
    console.log(`[paper_bot] #${iteration} — ${new Date().toISOString()}`);
    const closed = await closeResolved();
    if (closed.closed.length > 0) console.log(`[paper_bot] Auto-closed ${closed.closed.length} resolved position(s)`);
    await runPolymarket(paperArgs);
  }, intervalMs, opts);
}

async function runAlpacaPaperLoop(intervalMin: number, opts: RunPaperLoopOptions = {}) {
  const runStrategies = opts.runAutomatedStrategies
    || require('../strategies/strategy.ts').runAutomatedStrategies;
  const settings = opts.settings || loadRuntimeSettings();

  const initialGate = featureGate('bot_autopilot', {
    settings,
    surface: 'Alpaca Paper bot loop'
  });

  if (opts.once) {
    if (!initialGate.ok) {
      printPayload({
        ok: false,
        type: 'feature_gate',
        feature_flag: initialGate.flag,
        reason: initialGate.reason,
        hint: initialGate.hint
      }, opts.args || []);
      return 1;
    }
    console.log('[run bot alpaca-paper] Running one-shot automation pass...');
    const result = await runStrategies(buildAlpacaPaperStrategyArgs(opts));
    return resolveOneShotExitCode(result);
  }

  installShutdownHandlers();
  const effectiveIntervalMin = Math.max(1, Number(intervalMin) || 15);
  const intervalMs = effectiveIntervalMin * 60 * 1000;

  if (!initialGate.ok) {
    console.log(`[run bot alpaca-paper] Notice: bot_autopilot feature flag is disabled (${initialGate.reason}). Starting dormant loop waiting for enablement. Ctrl+C to stop.`);
  } else {
    console.log(`[run bot alpaca-paper] Starting Alpaca Paper automation loop every ${effectiveIntervalMin} min. Ctrl+C to stop.`);
  }

  return runManagedLoop('alpaca_paper_bot', async ({ iteration }: RunLoopTick) => {
    const currentSettings = opts.settings || loadRuntimeSettings();
    const currentGate = featureGate('bot_autopilot', { settings: currentSettings, surface: 'Alpaca Paper bot loop' });
    if (!currentGate.ok) {
      console.log(`[alpaca_paper_bot] #${iteration} — dormant (bot_autopilot flag is disabled)`);
      return;
    }
    console.log(`[alpaca_paper_bot] #${iteration} — ${new Date().toISOString()}`);
    const strategyArgs = buildAlpacaPaperStrategyArgs(opts);
    return await runStrategies(strategyArgs);
  }, intervalMs, opts);
}

async function runMt5BotLoop(intervalMin: number, opts: RunPaperLoopOptions = {}) {
  const runStrategies = opts.runAutomatedStrategies
    || require('../strategies/strategy.ts').runAutomatedStrategies;
  const settings = opts.settings || loadRuntimeSettings();

  const gate = featureGate('bot_autopilot', {
    settings,
    surface: 'MT5 bot loop'
  });
  if (!gate.ok) {
    printPayload({
      ok: false,
      type: 'feature_gate',
      feature_flag: gate.flag,
      reason: gate.reason,
      hint: gate.hint
    }, opts.args || []);
    return 1;
  }

  const effectiveIntervalMin = Math.max(1, Number(intervalMin) || 1);
  const intervalMs = effectiveIntervalMin * 60 * 1000;
  const strategyArgs = buildMt5StrategyArgs(opts);

  if (opts.once) {
    console.log('[run bot mt5] Running one-shot MT5 automation pass...');
    const result = await runStrategies(strategyArgs);
    return resolveOneShotExitCode(result);
  }

  installShutdownHandlers();
  console.log(`[run bot mt5] Starting MT5 automation loop every ${effectiveIntervalMin} min. Ctrl+C to stop.`);

  const start = opts.startLoop || startLoop;
  start('mt5_bot', async ({ iteration }: RunLoopTick) => {
    console.log(`[mt5_bot] #${iteration} — ${new Date().toISOString()}`);
    return await runStrategies(strategyArgs);
  }, intervalMs, { continueOnError: true });

  if (opts.waitForShutdown !== false) await new Promise(() => {});
  return 0;
}

async function commandRunBot(args: string[]) {
  const botSub = args[0] || 'paper';
  const botArgs = args.slice(1);

  if (botSub === 'mt5' || botSub === 'mt5-bot' || (botSub === 'paper' && botArgs.includes('--broker') && optionValue(botArgs, '--broker') === 'mt5')) {
    const settings = loadRuntimeSettings();
    const interval = numericOption(botArgs, '--interval', 1);
    const once = hasFlag(botArgs, '--once');
    const minTrustScore = numericOption(botArgs, '--min-trust-score', 65);

    return runMt5BotLoop(interval, {
      once,
      minTrustScore,
      allowedTimeframes: optionValue(botArgs, '--allowed-timeframes', null),
      args: botArgs,
      settings,
    });
  }

  if (botSub === 'alpaca-paper') {
    const settings = loadRuntimeSettings();
    const interval = numericOption(botArgs, '--interval', 1);
    const once = hasFlag(botArgs, '--once');
    const passes = botArgs.includes('--passes') ? numericOption(botArgs, '--passes', 0) : 0;
    const minTrustScore = numericOption(botArgs, '--min-trust-score', 70);
    const defaultMaxNotional = Number(process.env.ALPACA_PAPER_MAX_NOTIONAL) || 100;
    const defaultDailyNotional = Number(process.env.ALPACA_PAPER_DAILY_MAX_NOTIONAL) || 2500;
    const paperMaxNotional = botArgs.includes('--paper-max-notional')
      ? numericOption(botArgs, '--paper-max-notional', defaultMaxNotional)
      : (process.env.ALPACA_PAPER_MAX_NOTIONAL ? defaultMaxNotional : null);

    return runAlpacaPaperLoop(interval, {
      once,
      passes,
      minTrustScore,
      paperMaxNotional,
      paperDailyMaxNotional: botArgs.includes('--paper-daily-max-notional')
        ? numericOption(botArgs, '--paper-daily-max-notional', defaultDailyNotional)
        : (process.env.ALPACA_PAPER_DAILY_MAX_NOTIONAL ? defaultDailyNotional : null),
      allowedTimeframes: optionValue(botArgs, '--allowed-timeframes', null),
      args: botArgs,
      settings,
    });
  }

  if (botSub === 'paper') {
    const settings = loadRuntimeSettings();
    const requestedInterval = botArgs.includes('--interval')
      ? numericOption(botArgs, '--interval', null)
      : null;
    const once = hasFlag(botArgs, '--once');
    const passes = botArgs.includes('--passes') ? numericOption(botArgs, '--passes', 0) : 0;
    const strategy = optionValue(botArgs, '--strategy', 'low_prob_dip');

    return runPaperBotLoop(requestedInterval, {
      once,
      passes,
      strategy,
      settings,
      args: botArgs,
      sizingMode: optionValue(botArgs, '--sizing-mode', null),
      size: optionValue(botArgs, '--size', null),
      stopPrice: optionValue(botArgs, '--stop-price', null),
      maxPositionUsd: optionValue(botArgs, '--max-position-usd', null),
    });
  }

  if (botSub === 'live') {
    console.error('[run bot live] Not implemented here — use: sovereign bot run --live');
    return 1;
  }

  console.error(`[run bot] Unknown subcommand '${botSub}'. Use: paper | alpaca-paper | mt5 | live`);
  return 1;
}

async function commandRun(args: string[]) {
  const sub = args[0] || 'status';
  const rest = args.slice(1);

  if (sub === 'status' || sub === '--status') {
    const loops = getStatus();
    printPayload({ ok: true, loops }, args);
    return 0;
  }

  if (sub === 'stop') {
    const name = rest[0];
    if (!name) {
      console.error('[run stop] Usage: sovereign run stop <name>');
      return 1;
    }
    const stopped = stopLoop(name);
    printPayload({ ok: stopped, name, message: stopped ? `'${name}' stopped` : `'${name}' not running` }, args);
    return stopped ? 0 : 1;
  }

  if (sub === 'backfill') {
    const intervalMin = numericOption(rest, '--interval', 1440);
    const once       = hasFlag(rest, '--once');
    return runBackfillLoop(intervalMin, { once });
  }

  if (sub === 'bot') return commandRunBot(rest);

  if (sub === 'all') {
    const settings = loadRuntimeSettings();
    const botGate = featureGate('bot_autopilot', { settings, surface: 'Run all paper bot loop' });

    const requestedBotInterval = rest.includes('--interval-bot') ? numericOption(rest, '--interval-bot', null) : null;
    const intervalBotMin = resolveBotInterval({ requestedMinutes: requestedBotInterval, settings }).effective_interval_min;
    // Cadence comes from settings (user-tunable via `settings params --backfill-interval`);
    // an explicit --interval-backfill flag overrides and also forces the loop on.
    const explicitBackfill = rest.includes('--interval-backfill');
    const intervalBackfillMin = numericOption(rest, '--interval-backfill', settings.trading.backfill_interval_min || 1440);
    const autoBackfill = settings.feature_flags.auto_backfill === true || explicitBackfill;
    const once = hasFlag(rest, '--once');

    const { commandPolymarket } = require('../trade/trade.ts');
    const { commandMassBackfill } = require('../data/data.ts');

    installShutdownHandlers();
    console.log(`[run all] ${botGate.ok ? `paper_bot every ${intervalBotMin} min` : 'paper_bot disabled'}` + (autoBackfill ? `, backfill every ${intervalBackfillMin} min` : ', backfill disabled'));

    if (botGate.ok) {
      const paperArgs = buildPaperRunArgs({
        strategy: optionValue(rest, '--strategy', 'low_prob_dip'),
        sizingMode: optionValue(rest, '--sizing-mode', null),
        size: optionValue(rest, '--size', null),
        stopPrice: optionValue(rest, '--stop-price', null),
        maxPositionUsd: optionValue(rest, '--max-position-usd', null),
      });
      startLoop('paper_bot', async ({ iteration }: RunLoopTick) => {
        console.log(`[paper_bot] #${iteration} — ${new Date().toISOString()}`);
        await commandPolymarket(paperArgs);
      }, intervalBotMin * 60 * 1000, { continueOnError: true });
    } else {
      console.log(`[run all] ${botGate.reason}. ${botGate.hint}`);
    }

    if (autoBackfill) {
      // Forward-gap only: a 7-day window keeps each tick light (the ingest layer
      // fetches only the gap from latest-cached forward), so the timer never pulls
      // full history. Disabled by default — toggle via the auto_backfill flag.
      startLoop('backfill', async ({ iteration }: RunLoopTick) => {
        console.log(`[backfill] #${iteration} — ${new Date().toISOString()}`);
        await commandMassBackfill(['--days', '7', '--concurrency', '3']);
      }, intervalBackfillMin * 60 * 1000, { continueOnError: true });
    } else {
      console.log('[run all] auto_backfill is off — enable with: sovereign settings flags --flag auto_backfill --value true');
    }

    if (once) {
      // Let first tick fire then exit
      await new Promise((resolve) => setTimeout(resolve, 3000));
      stopLoop('paper_bot');
      stopLoop('backfill');
      return 0;
    }

    await new Promise(() => {});
    return 0;
  }

  console.error(`[run] Unknown subcommand '${sub}'. Use: status | bot paper | bot live | backfill | all`);
  return 1;
}

/**
 * TUI entry point for the "Persistent Runners" menu — presents a flat
 * Loop Status / Start Paper Bot / Start Auto-Backfill / Start All picker,
 * prompting for the same parameters the old flag-driven menu items exposed,
 * then delegates to commandRun. Direct CLI calls pass through untouched.
 */
async function commandRunnerMenu(args: string[]) {
  if (args.length > 0) return commandRun(args);

  (global as Record<string, unknown>).suppressLogs = true;
  const action = await promptSelect('Persistent Runners:', [
    { label: 'Loop Status (all active runners)', value: 'status' },
    { label: 'Start Paper Bot (Polymarket)', value: 'paper' },
    { label: 'Start Auto-Backfill Loop', value: 'backfill' },
    { label: 'Start All Runners (bot + backfill)', value: 'all' },
  ]);
  (global as Record<string, unknown>).suppressLogs = false;
  if (!action) return 0;

  if (action === 'status') return commandRun(['status']);

  if (action === 'paper') {
    (global as Record<string, unknown>).suppressLogs = true;
    const interval = await promptText('Interval (minutes):', '1');
    const strategy = await promptSelect('Strategy:', [
      { label: 'low_prob_dip', value: 'low_prob_dip' },
      { label: 'mean_revert', value: 'mean_revert' },
    ]);
    const once = await promptConfirm('Run once only?');
    (global as Record<string, unknown>).suppressLogs = false;
    const runArgs = ['bot', 'paper', '--interval', interval || '1', '--strategy', strategy || 'low_prob_dip'];
    if (once) runArgs.push('--once');
    return commandRun(runArgs);
  }

  if (action === 'backfill') {
    (global as Record<string, unknown>).suppressLogs = true;
    const interval = await promptText('Interval (minutes):', '1440');
    const once = await promptConfirm('Run once only?');
    (global as Record<string, unknown>).suppressLogs = false;
    const runArgs = ['backfill', '--interval', interval || '1440'];
    if (once) runArgs.push('--once');
    return commandRun(runArgs);
  }

  if (action === 'all') {
    (global as Record<string, unknown>).suppressLogs = true;
    const intervalBot = await promptText('Bot interval (minutes):', '1');
    const intervalBackfill = await promptText('Backfill interval (minutes):', '1440');
    (global as Record<string, unknown>).suppressLogs = false;
    return commandRun(['all', '--interval-bot', intervalBot || '1', '--interval-backfill', intervalBackfill || '1440']);
  }

  return 0;
}

module.exports = { buildPaperRunArgs, commandRun, commandRunnerMenu, resolvePaperBotInterval, runAlpacaPaperLoop, runMt5BotLoop, runPaperBotLoop };

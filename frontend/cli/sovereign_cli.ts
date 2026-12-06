#!/usr/bin/env node

if (process.argv[2] === '--version' || process.argv[2] === '-v') {
  process.stdout.write(`v${require('../../package.json').version}\n`);
  process.exit(0);
}

require('../../backend/services/runtime/ts_register.ts');
require('../../backend/services/runtime/env.ts');
(globalThis as Record<string, unknown>).suppressLogs = false;
const utils = require('./lib/utils.ts');
const { pageText, helpText, printPayload, logger } = utils;

const { commandStatus, commandCockpit } = require('./commands/operational/status.ts');
const { commandPortfolioMonitor } = require('./commands/operational/portfolio_monitor.ts');
const { commandMarket } = require('./commands/operational/market_monitor.ts');
const { commandRemote } = require('./commands/operational/remote.ts');
const { commandWeb } = require('./commands/operational/web.ts');
const { commandSetup, commandDoctor } = require('./commands/operational/setup.ts');
const { commandUpdate } = require('./commands/operational/update.ts');
const { commandBackend } = require('./commands/tools/backend.ts');
const { commandQuotes } = require('./commands/quotes/quotes.ts');
const { commandStrategyMenu, commandPropFirmMenu } = require('./commands/strategies/strategy.ts');
const { commandBacktest, commandOptimize, commandEdgeDecay, commandSweep, commandDemo, commandIndicators, commandModelCompare } = require('./commands/research/research.ts');
const { commandMassBt } = require('./commands/research/research_mass_bt.ts');
const { commandWatch, commandIngest, commandBackfill, commandMassBackfill, commandCacheClean, commandClearApiCache, commandValidate, commandPrune, commandLoc, commandUniverse, commandCryptoDeepBackfill, commandEquityDeepBackfill, commandFiveMinAccumulate, commandIntradayAccumulate, commandIntradayRollup } = require('./commands/data/data.ts');
const { commandBackfillDaemon, commandStopBackfillDaemon } = require('./commands/data/backfill_daemon.ts');
const { commandTrade, buildTradeGatewayLaunch, commandMt5, commandMt5Profile, commandMt5Connect, commandMt5Bridge, commandAutoTrade, commandAddPlatform, commandAgent, commandPolymarket, commandBot } = require('./commands/trade/trade.ts');
const { commandAuth, commandLogin, commandRegister, commandLogout, commandAuthStatus } = require('./commands/account/auth.ts');
const { commandSettings } = require('./commands/settings/settings.ts');
const { commandSecret } = require('./commands/settings/secret.ts');
const { commandRunnerMenu } = require('./commands/runner/run.ts');
const { commandMl } = require('./commands/research/ml.ts');
const { commandBias } = require('./commands/research/bias.ts');
const { commandScorecard } = require('./commands/research/scorecard.ts');
const { commandCombined } = require('./commands/research/combined.ts');
const { commandKillSwitch } = require('./commands/tools/kill_switch.ts');
const { commandRiskCheck } = require('./commands/tools/risk.ts');
const { commandMlPredict } = require('./commands/research/ml_predict.ts');
const { commandCluster } = require('./commands/operational/health.ts');
const { installDoubleCtrlCExit } = require('./lib/exit_guard.ts');

installDoubleCtrlCExit();

// What: Namespace router for `sovereign data <subcommand> [...args]`.
// Does: Dispatches data ingestion, backfill, validation, rollup, and maintenance subcommands to `commands/data/data.ts`.
// Why: Restores CLI parity for callers using the grouped `data <subcommand>` interface and returns exit 1 on missing/unknown subcommands.
async function commandData(args: string[]): Promise<number> {
  const subcommand = args[0] && !args[0].startsWith('-') ? args[0] : '';
  const dataHandlers: Record<string, (a: string[]) => Promise<number> | number> = {
    watch: (a) => commandWatch(a),
    ingest: (a) => commandIngest(a),
    backfill: (a) => commandBackfill(a),
    'mass-backfill': (a) => commandMassBackfill(a),
    'crypto-deep-backfill': (a) => commandCryptoDeepBackfill(a),
    'equity-deep-backfill': (a) => commandEquityDeepBackfill(a),
    'five-min-accumulate': (a) => commandFiveMinAccumulate(a),
    'intraday-accumulate': (a) => commandIntradayAccumulate(a),
    'intraday-rollup': (a) => commandIntradayRollup(a),
    'cache-clean': (a) => commandCacheClean(a),
    'clear-api-cache': (a) => commandClearApiCache(a),
    universe: (a) => commandUniverse(a),
    validate: (a) => commandValidate(a),
    check: (a) => commandValidate(a),
    prune: (a) => commandPrune(a),
    loc: (a) => commandLoc(a),
  };
  const handler = subcommand ? dataHandlers[subcommand] : undefined;
  if (!handler) {
    printPayload({
      ok: false,
      error: subcommand ? `Unknown data subcommand: ${subcommand}` : 'Missing data subcommand',
    }, args);
    return 1;
  }
  return await handler(args.slice(1));
}

async function handleCommand(args: string[]): Promise<number> {
  const isDebug = args.includes('--debug') || process.env.SOVEREIGN_DEBUG === 'true';
  if (isDebug) logger.info('Debug mode active');

  const command = args[0];
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    const topic = command === 'help' ? (args[1] || 'overview') : 'overview';
    pageText(helpText(topic), args.slice(command === 'help' ? 2 : 1));
    return 0;
  }
  // Canonical names match the COMMAND_MANIFEST in tui/manifest.ts.
  // Aliases below are CLI-only shorthands not shown in the TUI menu.
  const handlers: Record<string, (a: string[]) => Promise<number> | number> = {
    // --- Operational (manifest: op) ---
    status:           (a) => commandStatus(a),
    cluster:          (a) => commandCluster(a),
    remote:           (a) => commandRemote(a),
    web:              (a) => commandWeb(a),
    setup:            (a) => commandSetup(a),
    update:           (a) => commandUpdate(a),
    doctor:           (a) => commandDoctor(a),
    cockpit:          (a) => commandCockpit(a),
    watch:            (a) => commandWatch(a),
    ingest:           (a) => commandIngest(a),
    backfill:         (a) => commandBackfill(a),
    'mass-backfill':         (a) => commandMassBackfill(a),
    'backfill-daemon':       (a) => commandBackfillDaemon(a),
    'stop-backfill-daemon':  (a) => commandStopBackfillDaemon(a),
    'portfolio-monitor':     (a) => commandPortfolioMonitor(a),
    market:           (a) => commandMarket(a),
    'cache-clean':           (a) => commandCacheClean(a),
    'clear-api-cache':       (a) => commandClearApiCache(a),
    universe:         (a) => commandUniverse(a),
    check:            (a) => commandValidate(a),
    // --- Backend (manifest: backend) ---
    backend:          (a) => commandBackend(a),
    'kill-switch':    (a) => commandKillSwitch(a),
    risk:             (a) => commandRiskCheck(a),
    'risk-check':     (a) => commandRiskCheck(a),
    // --- Research (manifest: research) ---
    bias:             (a) => commandBias(a),
    scorecard:        (a) => commandScorecard(a),
    combined:         (a) => commandCombined(a),
    bt:               (a) => commandBacktest(a),
    'mass-bt':        (a) => commandMassBt(a),
    massbt:           (a) => commandMassBt(a),
    'bt-matrix':      (a) => commandMassBt(a),
    features:         (a) => commandIndicators(a),
    ml:               (a) => commandMl(a),
    'ml-predict':     (a) => commandMlPredict(a),
    'ml-compare':     (a) => commandMlPredict(a),
    models:           (a) => commandModelCompare(a),
    'strategy-explore': (a) => commandStrategyMenu(['explore', ...a]),
    optimize:         (a) => commandOptimize(a),
    sweep:            (a) => commandSweep(a),
    'edge-decay':     (a) => commandEdgeDecay(a),
    // --- Strategy (manifest: trade — sub-menu under Execution & Trading) ---
    strategy:         (a) => commandStrategyMenu(a),
    'prop-firms':     (a) => commandPropFirmMenu(a),
    // --- Trade (manifest: trade) ---
    trade:            (a) => commandTrade(a),
    positions:        (a) => commandTrade(['positions', ...a]),
    portfolio:        (a) => commandTrade(['aggregate_portfolio', ...a]),
    alpaca:           (a) => commandTrade(a),
    mt5:              (a) => commandMt5(a),
    'add-platform':   (a) => commandAddPlatform(a),
    'auto-trade':     (a) => commandAutoTrade(a),
    agent:            (a) => commandAgent(a),
    polymarket:       (a) => commandPolymarket(a),
    bot:              (a) => commandBot(a),
    // --- Runner (manifest: trade — sub-menu under Execution & Trading) ---
    run:              (a) => commandRunnerMenu(a),
    // --- Settings (manifest: settings) ---
    settings:         (a) => commandSettings(a),
    secret:           (a) => commandSecret(a),
    secrets:          (a) => commandSecret(a),
    // --- Account (manifest: account) ---
    login:            (a) => commandLogin(a),
    register:         (a) => commandRegister(a),
    logout:           () =>  commandLogout(),
    'auth-status':    () =>  commandAuthStatus(),
    auth:             (a) => commandAuth(a),
    // --- CLI-only aliases (not in TUI manifest) ---
    clean:            (a) => commandCacheClean(a),   // alias: cache-clean
    validate:         (a) => commandValidate(a),      // alias: check
    backtest:         (a) => commandBacktest(a),      // alias: bt
    indicators:       (a) => commandIndicators(a),    // alias: features
    quotes:           (a) => commandQuotes(a),
    'mt5-profile':    (a) => commandMt5Profile(a),
    'mt5-connect':    (a) => commandMt5Connect(a),
    'mt5-bridge':     (a) => commandMt5Bridge(a),
    prune:            (a) => commandPrune(a),
    'db-prune':       (a) => commandPrune(a),
    demo:             (a) => commandDemo(a),
    loc:              (a) => commandLoc(a),
    whoami:           () =>  commandAuthStatus(),     // alias: auth-status
    data:             (a) => commandData(a),
    'crypto-deep-backfill':  (a) => commandCryptoDeepBackfill(a),
    'equity-deep-backfill':  (a) => commandEquityDeepBackfill(a),
    'five-min-accumulate':   (a) => commandFiveMinAccumulate(a),
    'intraday-accumulate':   (a) => commandIntradayAccumulate(a),
    'intraday-rollup':       (a) => commandIntradayRollup(a),
  };

  const handler = handlers[command];
  if (!handler) {
    printPayload({ error: 'Unknown command: ' + command }, args);
    return 1;
  }
  return await handler(args.slice(1));
}

// An EventEmitter that emits 'error' with zero listeners throws synchronously
// and crashes the process -- bypassing async/await rejection handling
// entirely, so no try/catch around a prompt call site can catch this class
// of failure. The dashboard spawns every interactive command (login/register/
// mt5/etc., see sovereign_dashboard.mjs's INTERACTIVE_CMDS) as a child with
// stdio:'inherit'; Windows ConPTY + inherited stdio + repeated raw-mode
// toggling (every masked-password prompt flips setRawMode true/false) is a
// real-world source of a transient stdin transport error. One guard here
// covers every prompt call site in the whole CLI, since they all share this
// one process's process.stdin.
function installStdinErrorGuard() {
  process.stdin.on('error', (err) => {
    console.error(`\n✖ stdin error: ${err && err.message ? err.message : err}`);
  });
}

// The real legacy TUI: the pre-Ink prompt-based menu (tui/engine.ts's
// runInteractiveMenu), distinct from sovereign_dashboard.mjs's grid+chat
// renderer -- this is what `LEGACY_TUI=1` and Settings > Layout > legacy
// both point to.
async function runLegacyMenu() {
  const { runInteractiveMenu, buildStatusLine } = utils;
  const { setAuthEmail, setStatusLine } = require('../tui/engine/engine.ts');
  const authLib = require('./lib/auth.ts');
  // TUI boot should stay local-only; expired auth refresh belongs to explicit auth flows.
  const user = await authLib.getAuthenticatedUser({ refreshExpired: false }).catch(() => null);
  if (user?.email) setAuthEmail(user.email);
  setStatusLine(buildStatusLine(user?.email || null));
  await runInteractiveMenu(handleCommand);
}

async function main() {
  installStdinErrorGuard();
  const args = process.argv.slice(2);
  if (args.length > 0) {
    return await handleCommand(args);
  }

  const { loadSettings } = require('../../backend/services/runtime/user_settings.ts');
  const isLegacyLayout = () => process.env.LEGACY_TUI === '1' || loadSettings().layout === 'legacy';

  if (!process.stdin.isTTY) {
    // No menu to loop without a real TTY (CI, piped stdin) -- same
    // single-shot fallback as before this engine-switch loop existed.
    await runLegacyMenu();
    return 0;
  }

  // Persistent TUI loop: whichever engine is "current" runs until the user
  // either quits it outright (dashboard 'q'/Ctrl+C just lets the child
  // process end naturally; the legacy menu's Exit/Ctrl+C call process.exit
  // directly, bypassing this loop) or switches Settings > Layout to the
  // other engine's side -- the dashboard self-exits on "legacy"
  // (sovereign_dashboard.mjs's handleRun), the legacy menu returns on
  // anything else (engine.ts's runInteractiveMenu).
  //
  // Neither exit path is tagged "I switched engines" vs "I just quit" --
  // both look identical from here (the child process simply ends). So the
  // loop only re-launches the other engine when the persisted layout value
  // actually changed during that run; if it's unchanged, the user quit
  // normally and this returns, ending the whole CLI process same as before
  // this loop existed.
  let lastLayout = loadSettings().layout;
  for (;;) {
    if (isLegacyLayout()) {
      await runLegacyMenu();
    } else {
      const { spawnSync } = require('child_process');
      const path = require('path');
      console.clear();
      spawnSync('node', [path.resolve(__dirname, '../tui/sovereign_dashboard.mjs')], { stdio: 'inherit' });
    }
    const currentLayout = loadSettings().layout;
    if (currentLayout === lastLayout) return 0;
    lastLayout = currentLayout;
  }
}

if (require.main === module) {
  main()
    .then((code) => {
      process.exitCode = Number.isInteger(code) ? code : 0;
    })
    .catch((error) => {
      console.error(error.stack || error.message);
      process.exitCode = 1;
    });
}

module.exports = {
  main,
  handleCommand,
  buildTradeGatewayLaunch,
  commandCockpit,
  renderCockpit: require('./commands/operational/status.ts').renderCockpit,
  currentPhaseLabel: utils.currentPhaseLabel,
  quoteProviderHeaderState: require('./commands/operational/status.ts').quoteProviderHeaderState,
  cryptoLimitForWindow: require('./commands/research/research.ts').cryptoLimitForWindow,
  filterCandlesByWindow: require('./commands/research/research.ts').filterCandlesByWindow,
  historicalWindowFromArgs: require('./commands/research/research.ts').historicalWindowFromArgs,
  buildCockpitModel: require('./commands/operational/status.ts').buildCockpitModel,
  backtestDataQualityError: require('./commands/research/research.ts').backtestDataQualityError,
};

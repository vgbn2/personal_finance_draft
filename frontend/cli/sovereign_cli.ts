#!/usr/bin/env node

if (process.argv[2] === '--version' || process.argv[2] === '-v') {
  const pkg = require('../../package.json') as { version: string };
  process.stdout.write(`v${pkg.version}\n`);
  process.exit(0);
}

require('../../shared/lib/runtime/ts_register.js');
require('../../shared/lib/runtime/env.ts');
(globalThis as typeof globalThis & { suppressLogs?: boolean }).suppressLogs = false;
const utils = require('./lib/utils.ts');
const { pageText, helpText, printPayload, logger } = utils;

const { commandStatus, commandCockpit } = require('./commands/operational/status.js');
const { commandPortfolioMonitor } = require('./commands/operational/portfolio_monitor.js');
const { commandMarket } = require('./commands/operational/market_monitor.js');
const { commandRemote } = require('./commands/operational/remote.js');
const { commandSetup, commandDoctor } = require('./commands/operational/setup.js');
const { commandUpdate } = require('./commands/operational/update.ts');
const { commandBackend } = require('./commands/tools/backend.ts');
const { commandQuotes } = require('./commands/quotes/quotes.js');
const { commandStrategyMenu, commandPropFirmMenu } = require('./commands/strategies/strategy.js');
const { commandBacktest, commandOptimize, commandEdgeDecay, commandSweep, commandDemo, commandIndicators, commandModelCompare } = require('./commands/research/research.js');
const { commandMassBt } = require('./commands/research/research_mass_bt.js');
const { commandWatch, commandIngest, commandBackfill, commandMassBackfill, commandCacheClean, commandClearApiCache, commandValidate, commandPrune, commandLoc, commandUniverse } = require('./commands/data/data.ts');
const { commandBackfillDaemon, commandStopBackfillDaemon } = require('./commands/data/backfill_daemon.ts');
const { commandTrade, buildTradeGatewayLaunch, commandMt5, commandMt5Profile, commandMt5Connect, commandMt5Bridge, commandAutoTrade, commandAddPlatform, commandAgent, commandPolymarket, commandBot } = require('./commands/trade/trade.js');
const { commandAuth, commandLogin, commandRegister, commandLogout, commandAuthStatus } = require('./commands/account/auth.ts');
const { commandSettings } = require('./commands/settings/settings.js');
const { commandSecret } = require('./commands/settings/secret.js');
const { commandRunnerMenu } = require('./commands/runner/run.js');
const { commandMl } = require('./commands/research/ml.js');
const { commandBias } = require('./commands/research/bias.ts');
const { commandScorecard } = require('./commands/research/scorecard.js');
const { commandCombined } = require('./commands/research/combined.ts');
const { commandKillSwitch } = require('./commands/tools/kill_switch.ts');
const { commandRiskCheck } = require('./commands/tools/risk.ts');
const { commandMlPredict } = require('./commands/research/ml_predict.ts');
const { commandCluster } = require('./commands/operational/health.ts');
const { installDoubleCtrlCExit } = require('./lib/exit_guard.ts');

installDoubleCtrlCExit();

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
  type CommandHandler = (a: string[]) => Promise<number> | number;
  const handlers: Record<string, CommandHandler> = {
    // --- Operational (manifest: op) ---
    status:           (a: string[]) => commandStatus(a),
    cluster:          (a: string[]) => commandCluster(a),
    remote:           (a: string[]) => commandRemote(a),
    setup:            (a: string[]) => commandSetup(a),
    update:           (a: string[]) => commandUpdate(a),
    doctor:           (a: string[]) => commandDoctor(a),
    cockpit:          (a: string[]) => commandCockpit(a),
    watch:            (a: string[]) => commandWatch(a),
    ingest:           (a: string[]) => commandIngest(a),
    backfill:         (a: string[]) => commandBackfill(a),
    'mass-backfill':         (a: string[]) => commandMassBackfill(a),
    'backfill-daemon':       (a: string[]) => commandBackfillDaemon(a),
    'stop-backfill-daemon':  (a: string[]) => commandStopBackfillDaemon(a),
    'portfolio-monitor':     (a: string[]) => commandPortfolioMonitor(a),
    market:           (a: string[]) => commandMarket(a),
    'cache-clean':           (a: string[]) => commandCacheClean(a),
    'clear-api-cache':       (a: string[]) => commandClearApiCache(a),
    universe:         (a: string[]) => commandUniverse(a),
    check:            (a: string[]) => commandValidate(a),
    // --- Backend (manifest: backend) ---
    backend:          (a: string[]) => commandBackend(a),
    'kill-switch':    (a: string[]) => commandKillSwitch(a),
    risk:             (a: string[]) => commandRiskCheck(a),
    'risk-check':     (a: string[]) => commandRiskCheck(a),
    // --- Research (manifest: research) ---
    bias:             (a: string[]) => commandBias(a),
    scorecard:        (a: string[]) => commandScorecard(a),
    combined:         (a: string[]) => commandCombined(a),
    bt:               (a: string[]) => commandBacktest(a),
    'mass-bt':        (a: string[]) => commandMassBt(a),
    massbt:           (a: string[]) => commandMassBt(a),
    'bt-matrix':      (a: string[]) => commandMassBt(a),
    features:         (a: string[]) => commandIndicators(a),
    ml:               (a: string[]) => commandMl(a),
    'ml-predict':     (a: string[]) => commandMlPredict(a),
    'ml-compare':     (a: string[]) => commandMlPredict(a),
    models:           (a: string[]) => commandModelCompare(a),
    'strategy-explore': (a: string[]) => commandStrategyMenu(['explore', ...a]),
    optimize:         (a: string[]) => commandOptimize(a),
    sweep:            (a: string[]) => commandSweep(a),
    'edge-decay':     (a: string[]) => commandEdgeDecay(a),
    // --- Strategy (manifest: trade — sub-menu under Execution & Trading) ---
    strategy:         (a: string[]) => commandStrategyMenu(a),
    'prop-firms':     (a: string[]) => commandPropFirmMenu(a),
    // --- Trade (manifest: trade) ---
    trade:            (a: string[]) => commandTrade(a),
    positions:        (a: string[]) => commandTrade(['positions', ...a]),
    portfolio:        (a: string[]) => commandTrade(['aggregate_portfolio', ...a]),
    alpaca:           (a: string[]) => commandTrade(a),
    mt5:              (a: string[]) => commandMt5(a),
    'add-platform':   (a: string[]) => commandAddPlatform(a),
    'auto-trade':     (a: string[]) => commandAutoTrade(a),
    agent:            (a: string[]) => commandAgent(a),
    polymarket:       (a: string[]) => commandPolymarket(a),
    bot:              (a: string[]) => commandBot(a),
    // --- Runner (manifest: trade — sub-menu under Execution & Trading) ---
    run:              (a: string[]) => commandRunnerMenu(a),
    // --- Settings (manifest: settings) ---
    settings:         (a: string[]) => commandSettings(a),
    secret:           (a: string[]) => commandSecret(a),
    secrets:          (a: string[]) => commandSecret(a),
    // --- Account (manifest: account) ---
    login:            (a: string[]) => commandLogin(a),
    register:         (a: string[]) => commandRegister(a),
    logout:           () =>  commandLogout(),
    'auth-status':    () =>  commandAuthStatus(),
    auth:             (a: string[]) => commandAuth(a),
    // --- CLI-only aliases (not in TUI manifest) ---
    clean:            (a: string[]) => commandCacheClean(a),   // alias: cache-clean
    validate:         (a: string[]) => commandValidate(a),      // alias: check
    backtest:         (a: string[]) => commandBacktest(a),      // alias: bt
    indicators:       (a: string[]) => commandIndicators(a),    // alias: features
    quotes:           (a: string[]) => commandQuotes(a),
    'mt5-profile':    (a: string[]) => commandMt5Profile(a),
    'mt5-connect':    (a: string[]) => commandMt5Connect(a),
    'mt5-bridge':     (a: string[]) => commandMt5Bridge(a),
    prune:            (a: string[]) => commandPrune(a),
    'db-prune':       (a: string[]) => commandPrune(a),
    demo:             (a: string[]) => commandDemo(a),
    loc:              (a: string[]) => commandLoc(a),
    whoami:           () =>  commandAuthStatus(),     // alias: auth-status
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
function installStdinErrorGuard(): void {
  process.stdin.on('error', (err: Error) => {
    console.error(`\n✖ stdin error: ${err && err.message ? err.message : err}`);
  });
}

// The real legacy TUI: the pre-Ink prompt-based menu (tui/engine.js's
// runInteractiveMenu), distinct from sovereign_dashboard.mjs's grid+chat
// renderer -- this is what `LEGACY_TUI=1` and Settings > Layout > legacy
// both point to.
async function runLegacyMenu(): Promise<void> {
  const { runInteractiveMenu, buildStatusLine } = utils;
  const { setAuthEmail, setStatusLine } = require('../tui/engine/engine.ts');
  const authLib = require('./lib/auth.ts');
  // TUI boot should stay local-only; expired auth refresh belongs to explicit auth flows.
  const user = await authLib.getAuthenticatedUser({ refreshExpired: false }).catch(() => null);
  if (user?.email) setAuthEmail(user.email);
  setStatusLine(buildStatusLine(user?.email || null));
  await runInteractiveMenu(handleCommand);
}

async function main(): Promise<number> {
  installStdinErrorGuard();
  const args = process.argv.slice(2);
  if (args.length > 0) {
    return await handleCommand(args);
  }

  const { loadSettings } = require('../../shared/lib/settings/user_settings.ts');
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
  // anything else (engine.js's runInteractiveMenu).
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
    .then((code: number) => {
      process.exitCode = Number.isInteger(code) ? code : 0;
    })
    .catch((error: unknown) => {
      console.error(error instanceof Error ? (error.stack || error.message) : String(error));
      process.exitCode = 1;
    });
}

module.exports = {
  main,
  handleCommand,
  buildTradeGatewayLaunch,
  commandCockpit,
  renderCockpit: require('./commands/operational/status.js').renderCockpit,
  currentPhaseLabel: utils.currentPhaseLabel,
  quoteProviderHeaderState: require('./commands/operational/status.js').quoteProviderHeaderState,
  cryptoLimitForWindow: require('./commands/research/research.js').cryptoLimitForWindow,
  filterCandlesByWindow: require('./commands/research/research.js').filterCandlesByWindow,
  historicalWindowFromArgs: require('./commands/research/research.js').historicalWindowFromArgs,
  buildCockpitModel: require('./commands/operational/status.js').buildCockpitModel,
  backtestDataQualityError: require('./commands/research/research.js').backtestDataQualityError,
};

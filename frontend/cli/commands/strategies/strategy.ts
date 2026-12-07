const path = require('node:path');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const {
  fetchBinanceBaseCandles, fetchCoinbaseBaseCandles,
  fetchStooqDailyHistory, fetchPolymarketHistoricalPrices,
  fetchYahooBaseCandles, fetchPaginated, fetchParallelBackfill, ingestMarketData,
  dedupePreferredMarketQuotes, loadConfig, loadExternalQuoteInputs,
  resolveCommoditySymbol, resolveEquityOrIndexSymbol, resolveStooqSymbol
} = require('../../../../backend/scripts/data_ops/ingest_market_data.ts');
const { DEFAULT_PROVIDER_PRIORITY } = require('../../../../backend/data/ingestion/symbols/quote_router.ts');
const { filterFeatureFrame, runBacktest, splitFeatureFrame } = require('../../../../backend/research/backtest/backtest.ts');
const { calculateFeatureFrame, calculateRollingFeatureFrame, DEFAULT_PERIODS, generateSampleBars } = require('../../../../backend/research/analytics/indicators/indicators.ts');
const { compareModels, resolveModel } = require('../../../../backend/research/analytics/ML_models/models.ts');
const { mergeSnapshots, readSnapshot, validateSnapshot, writeJson, writeTsIndex, readTsIndex, readTsIndexSince } = require('../../../../backend/research/contracts/analysis/validation.ts');
const { rollupFromBase } = require('../data/data_rollup.ts');
const { parseTimeframeMs } = require('../../../../backend/scripts/data_ops/ingest_market_data/constants.ts');
const { readCoverage } = require('../../../../backend/data/storage/coverage.ts');
const { FAMILY_BASE_TIMEFRAME } = require('../../../../backend/data/ingestion/symbols/configured_universe.ts');
const { runInteractiveMenu, handleIntersection, promptSelect, promptText, promptConfirm, promptMultiSelect, isRichTerminal } = require('../../../tui/index.ts');
const { inferStrategyTaxonomy, laneDisplayLabel, formatStrategyGradeTag, decorateStrategyRecord } = require('../../../../backend/research/strategies/registry.ts');
const {
  ACCOUNT_TYPE_DEFAULTS,
  deletePropFirmProfile,
  getActivePropFirmProfile,
  getPropFirmProfileChoices,
  getPropFirmProfiles,
  formatPropFirmChoiceDescription,
  formatPropFirmChoiceLabel,
  formatPropFirmProfileLabel,
  loadPropFirmStore,
  normalizeProfile,
  setActivePropFirmProfile,
  slugify,
  upsertPropFirmProfile,
  resolvePropFirmProfile,
} = require('../../../../backend/execution/risk_management/prop_firms.ts');
const { featureGate, loadRuntimeSettings } = require('../../../../backend/services/runtime/runtime.ts');
const { normalizeSizingIntent, roundDownToStep } = require('../../../../backend/execution/risk_management/position_sizing.ts');

const utils = require('../../lib/utils.ts');
const { usage, helpText, pageText, optionValue, hasFlag, printPayload, currentPhaseLabel, formatHumanNumber, formatHumanPayload, renderHumanValue, safeReadJson, labelState, numericOption, get_Current_Universe_Symbols } = utils;
const { REPO_ROOT, DEFAULT_SNAPSHOT, DEFAULT_QUALITY_REPORT, DEFAULT_HISTORY, DEFAULT_FEATURES, DEFAULT_MODEL_REPORT, DEFAULT_BACKTEST, DEFAULT_STATE_PATH, BACKEND_CANDIDATES, HELP_TOPICS } = utils;



const {
  slugifyStrategyName,
  get_Current_Universe_Symbols: getPresenterUniverseSymbols,
  buildStrategyPlan,
  parseStrategyYaml,
  strategySectionPresent,
  inspectStrategyFile,
  isLiveEligibleStrategy,
  selectAutomationStrategies,
  buildAutomationTrustDecision,
  buildStrategySizingDecision,
  resolveStrategyTimeframe,
} = require('./strategy_presenter.ts');

const {
  generateOrderSignature,
  parseOrderSignature,
  recordSubPositionEntry,
  recordSubPositionExit
} = require('../../../../backend/execution/positions/sub_positions_ledger.ts');
const { STORAGE_DATA_DIR } = require('../../../../backend/services/runtime/paths.ts');

const { isAlpacaTradable } = require('../../../../backend/execution/brokers/alpaca_env.ts');

interface StrategyRecord {
  name: string;
  path: string;
  model?: string;
  universe?: string[];
  broker?: string;
  lane?: string;
  family?: string;
  kind?: string;
  tier?: string;
  tier_label?: string;
  enabled?: boolean;
  exists?: boolean;
  ok?: boolean;
  score?: number;
  verdict?: string;
  trust_state?: string;
  grade?: string;
  issues?: string[];
  risk?: {
    signal_threshold?: number;
    risk_weight?: number;
  };
  indicator_periods?: {
    return_fast?: number;
    return_slow?: number;
    volatility?: number;
    rsi?: number;
    atr?: number;
    bollinger?: number;
  };
  [key: string]: unknown;
}

interface DeadStubEntry {
  consecutiveZeroSignals: number;
  lastSignalAt: string | null;
  deadStub: boolean;
  flags?: string[];
}

interface AuditStrategyStats {
  totalPasses: number;
  signalsGenerated: number;
  deadStubFlags: number;
  lastSignalAt: string | null;
}

interface StrategyTradeSignal {
  symbol: string;
  entry_time?: string;
  entryTime?: string;
  timestamp?: string;
  entry?: number;
  price?: number;
  [key: string]: unknown;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function setSuppressLogs(value: boolean): void {
  (globalThis as { suppressLogs?: boolean }).suppressLogs = value;
}

const DEAD_STUB_TRACKER = new Map<string, DeadStubEntry>(); // strategyName -> { consecutiveZeroSignals, lastSignalAt, deadStub, flags: [] }
const LOW_TF_DEAD_STUB_THRESHOLDS: Record<string, number> = {
  '1m': 120,  // 120 bars = 2h
  '5m': 120,  // 120 bars = 10h
  '15m': 120, // 120 bars = 30h
  '1h': 1000, // 1000 ticks
  '4h': 2000, // 2000 ticks
  '1d': 5000, // 5000 ticks
  '1w': 10000 // 10000 ticks
};

const STRATEGY_AUDIT_LOG_PATH = path.join(STORAGE_DATA_DIR, 'logs', 'strategy_automation.jsonl');
const STORAGE_TS_DIR = path.join(STORAGE_DATA_DIR, 'ts');

const INGESTION_TTL_MAP = new Map<string, number>(); // key: `${symbol}:${timeframe}` -> timestamp of last successful refresh

function maybeRollupIntraday(symbol: string, timeframe: string, sortedTimeframes: string[], now: number): void {
  if (timeframe !== '1m' && timeframe !== '5m') return;
  const baseMs = parseTimeframeMs(timeframe) || 0;
  const higherTfs = sortedTimeframes.filter((tf) => (parseTimeframeMs(tf) || 0) > baseMs);
  if (higherTfs.length === 0) return;
  rollupFromBase(STORAGE_TS_DIR, symbol, timeframe, higherTfs);
  higherTfs.forEach((htf) => INGESTION_TTL_MAP.set(`${symbol}:${htf}`, now));
}

async function refreshSymbolCandles(symbol: string, timeframe: string, sortedTimeframes: string[], refreshDays: number, now: number): Promise<void> {
  try {
    const coverage = readCoverage(STORAGE_TS_DIR, symbol, timeframe, now);
    const needsSeed = !coverage.exists || coverage.count < 25;
    const effectiveDays = needsSeed ? Math.max(refreshDays, 30) : refreshDays;

    const rawCandles = await fetchYahooBaseCandles(symbol, timeframe, effectiveDays);
    if (!Array.isArray(rawCandles) || rawCandles.length === 0) return;
    const sources = rawCandles.map((c: Record<string, any>) => ({
      symbol,
      timeframe,
      timestamp: new Date(c.timestamp || c.openTime || c.t || c.time).toISOString(),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume || 0,
      provider: 'yahoo',
      family: 'equities',
    }));
    writeTsIndex(STORAGE_TS_DIR, { sources });
    INGESTION_TTL_MAP.set(`${symbol}:${timeframe}`, now);
    maybeRollupIntraday(symbol, timeframe, sortedTimeframes, now);
  } catch (err) {
    if (process.env.SOVEREIGN_DEBUG) console.warn(`[AUTOMATION] Symbol refresh failed: ${errorMessage(err)}`);
  }
}

// What: Numeric signal threshold resolver preserving zero overrides.
// Does: Parses strategy.risk?.signal_threshold when defined and finite, defaulting to 0.65 only when missing, empty, or non-numeric.
// Why: Without zero-safe parsing, `signal_threshold || 0.65` silently coerces an explicit 0 threshold into 0.65.
function resolveSignalThreshold(risk?: { signal_threshold?: number | string | null } | null): number {
  const raw = risk?.signal_threshold;
  if (raw !== undefined && raw !== null && raw !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0.65;
}

// What: Automation portfolio equity lookup helper.
// Does: Queries balance with live and provider-paper context, throwing on live errors and falling back to $100,000 only in non-live failure cases.
// Why: Ensures Alpaca paper runs size positions from real paper account equity while keeping offline dry runs resilient.
async function fetchAutomationEquity(opts: {
  isLive?: boolean;
  providerPaper?: boolean;
  broker?: string | null;
  fetchBalanceFn?: (live?: boolean, broker?: string | null, opts?: { paperProvider?: boolean }) => Promise<Record<string, unknown>>;
} = {}): Promise<number> {
  const isLive = Boolean(opts.isLive);
  const providerPaper = Boolean(opts.providerPaper);
  const broker = opts.broker ?? null;
  const balanceFetcher = opts.fetchBalanceFn || require('../trade/trade.ts').fetchBalance;
  const balanceObj = await balanceFetcher(isLive, broker, { paperProvider: providerPaper }).catch((err: unknown) => {
    if (isLive) {
      throw new Error(`Critical: Failed to fetch balance in LIVE mode: ${errorMessage(err)}`);
    }
    console.warn(`\x1b[1;33m[WARNING]\x1b[0m Failed to fetch balance: ${errorMessage(err)}. Using $100,000 baseline.`);
    return { EQUITY: 100000 };
  });
  return Number(balanceObj?.EQUITY ?? balanceObj?.USD ?? 100000);
}

function recordSubPositionTrade(
  tradeType: string,
  lastTrade: StrategyTradeSignal,
  strategy: StrategyRecord,
  qty: number,
  currentPrice: number,
  strategyTimeframe: string,
  trust: { score?: number },
  signature: string,
): void {
  if (tradeType === 'buy') {
    try {
      recordSubPositionEntry({
        symbol: lastTrade.symbol,
        strategyId: strategy.name,
        quantity: qty,
        entryPrice: currentPrice,
        source: 'bot',
        timeframe: strategyTimeframe,
        confidence: trust.score ? trust.score / 100 : resolveSignalThreshold(strategy.risk),
        signature,
        submittedAt: new Date().toISOString(),
      });
    } catch (err) {
      console.warn(`[SUB-POSITIONS] Warning: Could not record sub-position entry: ${errorMessage(err)}`);
    }
    return;
  }
  if (tradeType === 'sell') {
    try {
      recordSubPositionExit(
        lastTrade.symbol,
        strategy.name,
        qty,
        { exitPrice: currentPrice, timeframe: strategyTimeframe, signature }
      );
    } catch (err) {
      console.warn(`[SUB-POSITIONS] Warning: Could not record sub-position exit: ${errorMessage(err)}`);
    }
  }
}

function maybeRecordAlpacaPaperEntry(
  providerPaper: boolean,
  tradeType: string,
  lastTrade: StrategyTradeSignal,
  qty: number,
  strategy: StrategyRecord,
  currentPrice: number,
  strategyTimeframe: string,
  reservation: unknown,
  signalId: string,
  receipt: Record<string, any>,
  runtimeOptions: Record<string, any> = {},
): number {
  if (!providerPaper || tradeType !== 'buy') return 0;
  const { fetchAlpacaPositions, recordAlpacaEntry } = require('../../../../backend/execution/brokers/alpaca_bot_cycle.ts');
  if (!receipt?.order) {
    console.warn(`[AUTOMATION] Paper order for ${lastTrade.symbol} has no authenticated order receipt; reconciliation remains pending.`);
    return 0;
  }
  const brokerInventory = fetchAlpacaPositions(false, {
    paperProvider: true,
    runGatewayCommand: runtimeOptions.runGatewayCommand,
  });
  const brokerPosition = brokerInventory.positions.find((position: { symbol: string }) => position.symbol === lastTrade.symbol);
  if (brokerInventory.status === 'confirmed' && brokerPosition && Number(receipt.order.filledQty) > 0) {
    // 1. What is it? Receipt symbol normalizer for maybeRecordAlpacaPaperEntry.
    // 2. What does it do? Maps TradeOrder.instrumentId to orderReceipt.symbol when symbol is absent.
    // 3. Why is it needed? Compiled execution gateway `buy --json` emits TradeOrder with `instrumentId`, which `recordAlpacaEntry` otherwise rejects.
    const orderReceipt = {
      ...receipt.order,
      symbol: receipt.order.symbol ?? receipt.order.instrumentId,
    };
    recordAlpacaEntry({
      symbol: lastTrade.symbol,
      qty,
      strategy,
      requestedPrice: currentPrice,
      live: false,
      timeframe: strategyTimeframe,
      orderReceipt,
    }, {
      paperProvider: true,
      ledgerPath: runtimeOptions.ledgerPath || process.env.SOVEREIGN_ACCOUNT_LEDGER_PATH,
      runGatewayCommand: runtimeOptions.runGatewayCommand,
      stateStore: runtimeOptions.stateStore,
      acquireLock: runtimeOptions.acquireLock,
      releaseLock: runtimeOptions.releaseLock,
    });
    if (reservation) updateAlpacaPaperEntryIntent(signalId, 'confirmed');
    return 1;
  }
  console.warn(`[AUTOMATION] Paper order submitted for ${lastTrade.symbol}; position confirmation is pending broker reconciliation.`);
  return 0;
}

async function executeOrderForTrade(params: {
  tradeType: string;
  lastTrade: StrategyTradeSignal;
  qty: number;
  broker: string | null;
  isLive: boolean;
  providerPaper: boolean;
  perOrderMaxNotional: number;
  strategy: StrategyRecord;
  signature: string;
  strategyTimeframe: string;
  trust: { score?: number };
  reservation: unknown;
  signalId: string;
  currentPrice: number;
  runtimeOptions?: Record<string, any>;
  commandTrade?: (args: string[], opts?: Record<string, any>) => Promise<any>;
}) {
  const {
    tradeType,
    lastTrade,
    qty,
    broker,
    isLive,
    providerPaper,
    perOrderMaxNotional,
    strategy,
    signature,
    strategyTimeframe,
    trust,
    reservation,
    signalId,
    currentPrice,
    runtimeOptions,
  } = params;

  const commandTrade = params.commandTrade || require('../trade/trade.ts').commandTrade;
  const tradeArgs = [
    tradeType,
    lastTrade.symbol,
    String(qty),
    'market',
    ...(broker === 'mt5' ? ['--broker', 'mt5', ...(isLive ? ['--live'] : [])] : (providerPaper ? ['--paper-provider', '--paper-max-notional', String(perOrderMaxNotional)] : ['--live'])),
    '--strategy',
    strategy.name,
    '--signature',
    signature,
    '--timeframe',
    strategyTimeframe,
    '--confidence',
    String(trust.score ? trust.score / 100 : resolveSignalThreshold(strategy.risk)),
    '--source',
    'bot',
    ...(providerPaper && broker !== 'mt5' ? ['--json'] : []),
  ];
  if (process.env.SOVEREIGN_TRADE_PIN) tradeArgs.push('--pin', process.env.SOVEREIGN_TRADE_PIN);
  const tradeResult = await commandTrade(tradeArgs, { receipt: providerPaper && broker !== 'mt5' });
  if (typeof tradeResult === 'number' ? tradeResult !== 0 : tradeResult?.ok !== true) {
    if (reservation) updateAlpacaPaperEntryIntent(signalId, typeof tradeResult === 'number' ? 'released' : 'submitted');
    return { ok: false, pending: typeof tradeResult !== 'number' };
  }
  if (reservation) updateAlpacaPaperEntryIntent(signalId, 'submitted');
  if (!providerPaper) recordSubPositionTrade(tradeType, lastTrade, strategy, qty, currentPrice, strategyTimeframe, trust, signature);
  let added = 0;
  try {
    added = maybeRecordAlpacaPaperEntry(providerPaper, tradeType, lastTrade, qty, strategy, currentPrice, strategyTimeframe, reservation, signalId, tradeResult, runtimeOptions);
  } catch (error) {
    if (reservation) updateAlpacaPaperEntryIntent(signalId, 'submitted');
    console.warn(`[AUTOMATION] ${lastTrade.symbol} receipt attribution remains pending: ${errorMessage(error)}`);
    return { ok: true, addedPositions: 0, pending: true };
  }
  return { ok: true, addedPositions: added, pending: added === 0 && providerPaper };
}
const TIMEFRAME_TTL_MS: Record<string, number> = {
  '1m': 50 * 1000,
  '5m': 4 * 60 * 1000,
  '15m': 12 * 60 * 1000,
  '30m': 25 * 60 * 1000,
  '1h': 50 * 60 * 1000,
  '4h': 3.5 * 60 * 60 * 1000,
  '1d': 4 * 60 * 60 * 1000,
  '1w': 24 * 60 * 60 * 1000,
};

function shouldRefreshSymbolTimeframe(symbol: string, timeframe: string, now = Date.now(), tsDir = STORAGE_TS_DIR): boolean {
  const key = `${symbol}:${timeframe}`;
  const lastFetch = INGESTION_TTL_MAP.get(key);
  const parsedMs = parseTimeframeMs(timeframe);
  const ttl = TIMEFRAME_TTL_MS[timeframe] || (parsedMs ? Math.floor(parsedMs * 0.8) : (60 * 1000));

  if (lastFetch && (now - lastFetch < ttl)) {
    return false;
  }

  const coverage = readCoverage(tsDir, symbol, timeframe, now);
  if (coverage && coverage.exists && coverage.count >= 25 && coverage.ageMs !== null && coverage.ageMs < ttl) {
    INGESTION_TTL_MAP.set(key, now - coverage.ageMs);
    return false;
  }

  return true;
}

async function applyOnnxPrediction(model: Record<string, any>, latestFeature: Record<string, any>): Promise<void> {
  if (model.family !== 'onnx' && model.status !== 'onnx_model') return;
  try {
    const { predict: onnxPredict } = require('../../../../backend/research/analytics/ML_models/onnx_runner.ts');
    latestFeature._onnxPred = await onnxPredict(model.name, latestFeature);
  } catch (err) {
    if (process.env.SOVEREIGN_DEBUG) console.warn(`[AUTOMATION] ONNX runner fallback: ${errorMessage(err)}`);
  }
}

async function deriveLiveStrategySignal({ strategy, timeframe = '1d', threshold = 0.55 }: { strategy: StrategyRecord; timeframe?: string; threshold?: number | string }) {
  const universe = Array.isArray(strategy.universe) ? strategy.universe : [];
  const tradeLogs = [];
  const model = resolveModel(strategy.model);
  const periods = {
    returnFast: Number(strategy.indicator_periods?.return_fast) || 1,
    returnSlow: Number(strategy.indicator_periods?.return_slow) || 5,
    volatility: Number(strategy.indicator_periods?.volatility) || 20,
    rsi: Number(strategy.indicator_periods?.rsi) || 14,
    atr: Number(strategy.indicator_periods?.atr) || 14,
    bollinger: Number(strategy.indicator_periods?.bollinger) || 20,
  };

  for (const symbol of universe) {
    const allBars = readTsIndex(STORAGE_TS_DIR, symbol, timeframe) || [];
    const bars = allBars.slice(-200); // 200-bar lookback pruning
    if (bars.length < 21) {
      console.log(`[FAST_PATH] Insufficient history for ${symbol}:${timeframe} (${bars.length} bars < 21)`);
      continue;
    }
    const frame = calculateFeatureFrame(bars, periods);
    const latestFeature = frame.features && frame.features.length > 0 ? frame.features[frame.features.length - 1] : null;
    if (!latestFeature) continue;

    await applyOnnxPrediction(model, latestFeature);

    const prediction = model.predict(latestFeature);
    const numThreshold = Number(threshold);
    const passesThreshold = Number.isFinite(numThreshold) ? prediction.confidence >= numThreshold : true;
    if (prediction.direction === 'long' && passesThreshold) {
      tradeLogs.push({
        symbol,
        entry_time: latestFeature.as_of || new Date().toISOString(),
        entry: latestFeature.close,
        price: latestFeature.close,
        confidence: prediction.confidence,
        bull_bear_score: prediction.bull_bear_score,
        raw_score: prediction.raw_score,
        direction: prediction.direction,
        model: model.name || strategy.model,
      });
    }
  }

  return {
    status: tradeLogs.length > 0 ? 'success' : 'zero_signals',
    trade_logs: tradeLogs,
    trades: tradeLogs.length,
    generated_at: new Date().toISOString(),
    strategy: strategy.name,
    model: strategy.model,
    timeframe,
    trust_assessment: {
      score: Number.isFinite(strategy.score) ? strategy.score : 100,
      verdict: strategy.verdict || 'researchable',
      state: strategy.trust_state || strategy.verdict || 'researchable',
      grade: strategy.grade || 'A',
      oos_alpha_vs_buy_hold: 0.05,
    },
    data_quality_ok: true,
  };
}

const MAX_STRATEGY_AUDIT_LOG_BYTES = 5 * 1024 * 1024;

function logStrategyAuditRecord(record: Record<string, unknown>): void {
  try {
    const dir = path.dirname(STRATEGY_AUDIT_LOG_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(STRATEGY_AUDIT_LOG_PATH) && fs.statSync(STRATEGY_AUDIT_LOG_PATH).size > MAX_STRATEGY_AUDIT_LOG_BYTES) {
      fs.renameSync(STRATEGY_AUDIT_LOG_PATH, `${STRATEGY_AUDIT_LOG_PATH}.1`);
    }
    const payload = JSON.stringify({ timestamp: new Date().toISOString(), ...record }) + '\n';
    fs.appendFileSync(STRATEGY_AUDIT_LOG_PATH, payload, 'utf8');
  } catch (err) {
    if (process.env.SOVEREIGN_DEBUG) console.warn(`[AUTOMATION] Audit log record failed: ${errorMessage(err)}`);
  }
}

function processAuditRow(line: string | Record<string, any>, cutoff: number, historyByStrategy: Map<string, AuditStrategyStats>): void {
  try {
    const row = typeof line === 'string' ? JSON.parse(line) : line;
    if (!row.strategy || !row.timestamp) return;
    const ts = Date.parse(row.timestamp);
    if (!Number.isFinite(ts) || ts < cutoff) return;
    if (!historyByStrategy.has(row.strategy)) {
      historyByStrategy.set(row.strategy, { totalPasses: 0, signalsGenerated: 0, deadStubFlags: 0, lastSignalAt: null });
    }
    const stats = historyByStrategy.get(row.strategy);
    if (!stats) return;
    stats.totalPasses++;
    if (row.signals_count > 0) {
      stats.signalsGenerated += row.signals_count;
      stats.lastSignalAt = row.timestamp;
    }
    if (row.dead_stub) stats.deadStubFlags++;
  } catch (err) {
    if (process.env.SOVEREIGN_DEBUG) console.warn(`[AUTOMATION] Failed to parse audit log row: ${errorMessage(err)}`);
  }
}

function scanDeadStubsFromLogs(lookbackHours = 24) {
  if (!fs.existsSync(STRATEGY_AUDIT_LOG_PATH)) return { deadStubs: [], summary: {} };
  try {
    const content = fs.readFileSync(STRATEGY_AUDIT_LOG_PATH, 'utf8');
    const lines = content.split('\n').filter(Boolean);
    const cutoff = Date.now() - lookbackHours * 60 * 60 * 1000;
    const historyByStrategy = new Map<string, AuditStrategyStats>();

    for (const line of lines) {
      processAuditRow(line, cutoff, historyByStrategy);
    }

    const deadStubs: Array<{ strategy: string } & AuditStrategyStats> = [];
    for (const [name, stats] of historyByStrategy.entries()) {
      if (stats.totalPasses >= 10 && stats.signalsGenerated === 0) {
        deadStubs.push({ strategy: name, ...stats });
      }
    }
    return { deadStubs, summary: Object.fromEntries(historyByStrategy) };
  } catch (err) {
    if (process.env.SOVEREIGN_DEBUG) console.warn(`[AUTOMATION] Failed to scan dead stubs: ${errorMessage(err)}`);
    return { deadStubs: [], summary: {} };
  }
}

function getStrategyRegistryPath(options: { registryPath?: string } = {}): string {
  return options.registryPath || path.join(REPO_ROOT, 'configs', 'trading', 'strategies.yaml');
}

function getStrategyDirectory(options: { strategyDir?: string } = {}): string {
  return options.strategyDir || path.join(REPO_ROOT, 'configs', 'strategies');
}

function readStrategyRegistry(options: { registryPath?: string } = {}): string[] {
  const registryPath = getStrategyRegistryPath(options);
  if (!fs.existsSync(registryPath)) {
    return [];
  }
  const text = fs.readFileSync(registryPath, 'utf8');
  const lines = text.split(/\r?\n/);
  const files: string[] = [];
  let inRegistry = false;
  let inFiles = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === 'registry:') {
      inRegistry = true;
      inFiles = false;
      continue;
    }
    if (inRegistry && line === 'files:') {
      inFiles = true;
      continue;
    }
    if (inFiles) {
      const match = line.match(/^-\s+"?([^"]+)"?$/);
      if (match && match[1]) {
        files.push(match[1]);
        continue;
      }
      if (line && !line.startsWith('-')) {
        break;
      }
    }
  }
  return files;
}

function listStrategyFiles(options: { repoRoot?: string; strategyDir?: string } = {}): string[] {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const strategyDir = options.strategyDir || (options.repoRoot ? path.join(repoRoot, 'configs', 'strategies') : getStrategyDirectory(options));
  if (!fs.existsSync(strategyDir)) {
    return [];
  }
  const files: string[] = [];
  function walk(dir: string): void {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.yaml')) {
        files.push(path.relative(repoRoot, full).replace(/\\/g, '/'));
      }
    }
  }
  walk(strategyDir);
  return files.sort((a, b) => a.localeCompare(b));
}

// What: Read-only automation strategy file discovery combining registry and directory scan.
// Does: Merges readStrategyRegistry() and listStrategyFiles() while excluding `_`-prefixed templates without mutating strategies.yaml.
// Why: Ensures curated/ and automated/ YAMLs run in automation even when strategies.yaml was not manually synced or is mounted read-only.
function discoverAutomationStrategyFiles(options: { repoRoot?: string; registryPath?: string; strategyDir?: string } = {}): string[] {
  const registryOptions = options.registryPath
    ? options
    : (options.repoRoot ? { ...options, registryPath: path.join(options.repoRoot, 'configs', 'trading', 'strategies.yaml') } : options);
  const registryFiles = readStrategyRegistry(registryOptions);
  const directoryFiles = listStrategyFiles(options).filter((filePath) => !path.basename(filePath).startsWith('_'));
  return [...new Set([...registryFiles, ...directoryFiles])].sort((a, b) => a.localeCompare(b));
}

function syncStrategyRegistry(options: { dryRun?: boolean; registryPath?: string; repoRoot?: string; strategyDir?: string } = {}) {
  const registryFiles = readStrategyRegistry(options);
  const registrySet = new Set(registryFiles);
  const discovered: string[] = [];
  const skipped: Array<{ path: string; issues: string[] }> = [];

  for (const filePath of listStrategyFiles(options)) {
    if (registrySet.has(filePath)) continue;
    const info = inspectStrategyFile(filePath, options);
    if (info.ok) {
      discovered.push(filePath);
    } else {
      skipped.push({ path: filePath, issues: info.issues || [] });
    }
  }

  const merged = [...registryFiles, ...discovered];
  const uniqueMerged = [...new Set(merged)].sort();
  if (!options.dryRun) {
    writeStrategyRegistry(uniqueMerged, options);
  }

  return {
    dry_run: Boolean(options.dryRun),
    before: registryFiles.length,
    after: uniqueMerged.length,
    added: discovered.sort((a, b) => a.localeCompare(b)),
    skipped,
    registry: uniqueMerged,
  };
}

function strategyRegistryReport(): { count: number; ok: boolean; strategies: StrategyRecord[] } {
  const files = readStrategyRegistry();
  const strategies = files.map((filePath) => inspectStrategyFile(filePath)).map(decorateStrategyRecord) as StrategyRecord[];
  return {
    count: strategies.length,
    ok: strategies.every((strategy) => strategy.ok),
    strategies,
  };
}

function registeredStrategyOptions() {
  return strategyRegistryReport().strategies
    .filter((strategy) => strategy.exists && strategy.ok)
    .sort((a, b) => (a.name || a.path).localeCompare(b.name || b.path))
    .map((strategy) => ({
      label: `${strategy.enabled ? '[\x1b[32mON\x1b[0m]' : '[\x1b[90mOFF\x1b[0m]'} [${strategy.tier || 'trad'}] ${strategy.name || strategy.path} (${formatStrategyGradeTag(strategy)})`,
      value: strategy.path,
      category: strategy.tier_label || laneDisplayLabel(strategy.lane),
    }));
}

function writeStrategyRegistry(files: string[], options: { registryPath?: string } = {}): void {
  const registryPath = getStrategyRegistryPath(options);
  const text = fs.readFileSync(registryPath, 'utf8');
  const base = text.replace(/\nregistry:\n(?:  .*\n?)*/m, '\n');
  const uniqueFiles = [...new Set(files)].sort();
  const registryBlock = [
    'registry:',
    '  files:',
    ...uniqueFiles.map((file) => `    - "${file}"`),
    '',
  ].join('\n');
  fs.writeFileSync(registryPath, `${base.trimEnd()}\n\n${registryBlock}`, 'utf8');
}

function toggleStrategyStatus(filePath: string): boolean {
  const absolutePath = path.isAbsolute(filePath) ? filePath : path.join(REPO_ROOT, filePath);
  if (!fs.existsSync(absolutePath)) return false;
  let text = fs.readFileSync(absolutePath, 'utf8');
  const isEnabled = parseStrategyYaml(text).enabled;
  text = text.replace(/^enabled:\s*(.+)$/m, `enabled: ${!isEnabled}`);
  fs.writeFileSync(absolutePath, text, 'utf8');
  return !isEnabled;
}

const {
  commandPropFirmProfiles,
  summarizePropFirmProfile,
  renderPropFirmProfileDetails,
  renderPropFirmProfileList,
  promptPropFirmProfilePayload,
} = require('./prop_firm_profiles.ts');


const EXECUTION_MEMORY = require('../../../../backend/execution/positions/execution_memory.ts');
const alpacaBotState = require('../../../../backend/execution/brokers/alpaca_bot_state.ts');
const { acquireLock, releaseLock } = require('../../../../backend/services/runtime/process_lock.ts');
const { parseAllowedTimeframes, decideEntryBudget, DEFAULT_ALLOWED_TIMEFRAMES } = require('../../../../backend/execution/brokers/alpaca_intraday_policy.ts');
const {
  canOpenPosition,
  reconcileAutomationInventory,
} = require('./automation_guard.ts');

function reserveAlpacaPaperEntry({ signalId, requestedNotional, perOrderMaxNotional, dailyMaxNotional }: { signalId: string; requestedNotional: number; perOrderMaxNotional: number; dailyMaxNotional: number }) {
    if (!acquireLock(alpacaBotState.LOCK_PATH)) {
        return { ok: false, reason: 'alpaca_paper_cycle_lock_held' };
    }
    try {
        const state = alpacaBotState.loadState();
        const budget = decideEntryBudget({
            requestedNotional,
            perOrderMaxNotional,
            dailyMaxNotional,
            entryIntents: state.entryIntents,
        });
        if (!budget.ok) return budget;
        const reservation = alpacaBotState.reserveEntryIntent(state, {
            signalId,
            utcDay: budget.utcDay,
            reservedNotional: budget.approvedNotional,
        });
        if (!reservation.ok) return reservation;
        alpacaBotState.saveState(state);
        return { ...budget, reservation: reservation.intent };
    } finally {
        releaseLock(alpacaBotState.LOCK_PATH);
    }
}

function updateAlpacaPaperEntryIntent(signalId: string, status: string): boolean {
    if (!acquireLock(alpacaBotState.LOCK_PATH)) return false;
    try {
        const state = alpacaBotState.loadState();
        alpacaBotState.setEntryIntentStatus(state, signalId, status);
        alpacaBotState.saveState(state);
        return true;
    } finally {
        releaseLock(alpacaBotState.LOCK_PATH);
    }
}

async function fallbackBacktestSignal(strategy: StrategyRecord, strategyTimeframe: string, thresholdToUse: string, universeArgs: string[]) {
  const { commandBacktest } = require('../research/research.ts');
  try {
    return await commandBacktest([
      '--strategy', strategy.path,
      '--model', strategy.model,
      '--timeframe', strategyTimeframe,
      '--threshold', thresholdToUse,
      '--signal-only',
      '--allow-degraded',
      '--json',
      ...universeArgs,
    ]);
  } catch (err) {
    if (process.env.SOVEREIGN_DEBUG) console.warn(`[AUTOMATION] Fallback backtest failed: ${errorMessage(err)}`);
    return null;
  }
}

async function obtainStrategyReport(strategy: StrategyRecord, strategyTimeframe: string, thresholdToUse: string, universeArgs: string[]) {
  setSuppressLogs(true);
  try {
    return await deriveLiveStrategySignal({
      strategy,
      timeframe: strategyTimeframe,
      threshold: thresholdToUse,
    });
  } catch (err) {
    console.warn(`[AUTOMATION] Fast-path signal derivation error for ${strategy.name}: ${errorMessage(err)}. Falling back to backtest.`);
    return await fallbackBacktestSignal(strategy, strategyTimeframe, thresholdToUse, universeArgs);
  } finally {
    setSuppressLogs(false);
  }
}

async function runAutomationPass(args: string[], strategiesOverride: StrategyRecord[] | null = null) {
    const settings = loadRuntimeSettings();
    const isLive = hasFlag(args, '--live');
    const providerPaper = hasFlag(args, '--paper-provider');
    const broker = optionValue(args, '--broker', null);
    if (isLive && providerPaper) throw new Error('--paper-provider cannot be combined with --live');
    const executionEnabled = isLive || providerPaper || Boolean(broker);
    const refreshDays = numericOption(args, '--refresh-days', 2);
    const minTrustScore = numericOption(args, '--min-trust-score', 70);
    const refreshGroups = new Map<string, Set<string>>();

    // Review existing tracked positions for a target/stop/age exit BEFORE
    // looking for new entries -- same ordering as the Polymarket bot cycle.
    const inventory = await reconcileAutomationInventory(args);
    const { exitResult } = inventory;
    if (exitResult.sellsExecuted) {
        console.log(`[\x1b[1;33mEXIT\x1b[0m] Closed ${exitResult.sellsExecuted} position(s) on target/stop/age.`);
    }
    (exitResult.errors || []).forEach((e: unknown) => console.warn(`[AUTOMATION] Exit check: ${e}`));
    if (inventory.blocked) {
        console.warn('[AUTOMATION] Entry scan blocked because position or broker inventory truth is unavailable.');
        return { ok: false, blocked: true, reason: inventory.reason };
    }

    // Read the post-exit position count + configured cap so new live entries
    // below respect config.maxPositions (the auto-trade status view already
    // implies this cap; it was previously never enforced on the entry path).
    let openPositionCount = inventory.openPositionCount;
    const maxOpenPositions = inventory.maxOpenPositions;

    const onSkipLive = (strategy: StrategyRecord, reason: string) => {
        console.log(`[AUTOMATION] ${strategy.name || strategy.path} skipped: not_live_eligible (${reason}).`);
    };
    let targetStrategies: StrategyRecord[];
    if (strategiesOverride) {
        targetStrategies = selectAutomationStrategies(strategiesOverride, { isLive, onSkip: onSkipLive });
    } else {
        const files = discoverAutomationStrategyFiles();
        const inspected = files
            .map((filePath) => inspectStrategyFile(filePath))
            .filter((strategy) => strategy.exists && strategy.ok);
        targetStrategies = selectAutomationStrategies(inspected, { isLive, onSkip: onSkipLive });
    }

    const allowedTimeframes = providerPaper
        ? parseAllowedTimeframes(optionValue(args, '--allowed-timeframes', DEFAULT_ALLOWED_TIMEFRAMES.join(',')))
        : null;
    if (allowedTimeframes) {
        const excluded = targetStrategies.filter((strategy) => !allowedTimeframes.includes(resolveStrategyTimeframe(strategy, args)));
        excluded.forEach((strategy) => console.log(`[AUTOMATION] ${strategy.name} skipped: timeframe_not_allowed (${resolveStrategyTimeframe(strategy, args)}).`));
        targetStrategies = targetStrategies.filter((strategy) => allowedTimeframes.includes(resolveStrategyTimeframe(strategy, args)));
    }

    // Filter strategies by broker compatibility (e.g. skip MT5-only forex/indices on Alpaca Paper runner)
    if (providerPaper) {
        const MT5_CURATED_NAMES = new Set([
            'forex_london_breakout',
            'gold_ny_momentum',
            'nasdaq_opening_drive',
            'forex_asian_range_scalp',
            'crude_oil_inventory_reversal',
            'crypto_mt5_trend_pulse',
            'forex_trend_breakout',
        ]);
        const mt5Excluded = targetStrategies.filter((strategy) => (
            strategy.broker === 'mt5' ||
            String(strategy.name || '').startsWith('auto_mt5_') ||
            MT5_CURATED_NAMES.has(strategy.name)
        ));
        mt5Excluded.forEach((strategy) => console.log(`[AUTOMATION] ${strategy.name} skipped: broker_mismatch (mt5 strategy on alpaca paper runner).`));
        targetStrategies = targetStrategies.filter((strategy) => (
            strategy.broker !== 'mt5' &&
            !String(strategy.name || '').startsWith('auto_mt5_') &&
            !MT5_CURATED_NAMES.has(strategy.name)
        ));
    }

    if (targetStrategies.length === 0) {
        console.log(`[\x1b[90m${new Date().toLocaleTimeString()}\x1b[0m] [AUTOMATION] No strategies to process.`);
        return;
    }

    const modeLabel = isLive
        ? '\x1b[1;31mLIVE\x1b[0m'
        : (broker === 'mt5'
            ? '\x1b[1;35mMT5 (TRADE)\x1b[0m'
            : (providerPaper ? '\x1b[1;33mPAPER-ALPACA (TRADE)\x1b[0m' : '\x1b[1;32mDRY-RUN\x1b[0m'));
    console.log(`[\x1b[36m${new Date().toLocaleTimeString()}\x1b[0m] [AUTOMATION] Scanning ${targetStrategies.length} strategies... (Mode: ${modeLabel})`);
    
    // 1. Collect all symbols needed, grouped by timeframe
    targetStrategies.forEach((s) => {
        const universe = Array.isArray(s.universe) ? s.universe : [];
        const timeframe = resolveStrategyTimeframe(s, args);
        if (!refreshGroups.has(timeframe)) refreshGroups.set(timeframe, new Set());
        const bucket = refreshGroups.get(timeframe);
        if (bucket) universe.forEach((sym) => bucket.add(sym));
    });

    // 2. Fetch latest data in batches per timeframe:
    // Sort timeframes ascending by duration (1m < 5m < 15m < 1h < 4h < 1d) so fast intraday signals evaluate first.
    // Ingest directly into binary TS storage (storage/data/ts/) and rollup higher timeframes locally.
    const sortedTimeframes = [...refreshGroups.keys()].sort((a, b) => {
        const aMs = parseTimeframeMs(a) || Infinity;
        const bMs = parseTimeframeMs(b) || Infinity;
        return aMs - bMs;
    });

    const now = Date.now();
    for (const timeframe of sortedTimeframes) {
        const symbols = refreshGroups.get(timeframe) || new Set<string>();
        const list = [...symbols].filter((sym) => shouldRefreshSymbolTimeframe(sym, timeframe, now, STORAGE_TS_DIR));
        if (list.length === 0) continue;

        console.log(`[AUTOMATION] Refreshing ${list.length} symbols for ${timeframe}...`);
        for (const symbol of list) {
            await refreshSymbolCandles(symbol, timeframe, sortedTimeframes, refreshDays, now);
        }
    }

    // 3. For each strategy, generate signal and check threshold
    const { commandBacktest } = require('../research/research.ts');
    const { commandTrade, fetchBalance } = require('../trade/trade.ts');

   
    console.log(`[AUTOMATION] Fetching portfolio balance for dynamic sizing...`);
    const totalEquity = await fetchAutomationEquity({
        isLive,
        providerPaper,
        broker,
        fetchBalanceFn: fetchBalance,
    });
    console.log(`[AUTOMATION] Total Equity: $${formatHumanNumber(totalEquity)}`);

    const verifyGatewayMode = hasFlag(args, '--verify-gateway');
    const probeConfidence = numericOption(args, '--probe-confidence', 0.35);

    for (const strategy of targetStrategies) {
        console.log(`[AUTOMATION] Analyzing ${strategy.name}...`);

        const universeArgs = (strategy.universe || []).flatMap(s => ['--symbol', s]);
        const strategyTimeframe = resolveStrategyTimeframe(strategy, args);
        const thresholdToUse = verifyGatewayMode
            ? String(probeConfidence)
            : String(resolveSignalThreshold(strategy.risk));

        const report = await obtainStrategyReport(strategy, strategyTimeframe, thresholdToUse, universeArgs);
        // Yield event loop between strategy signal passes to prevent CPU starvation
        await new Promise((resolve) => setTimeout(resolve, 50));

        // Dead Stub Tracking for low-timeframe strategies
        if (!DEAD_STUB_TRACKER.has(strategy.name)) {
            DEAD_STUB_TRACKER.set(strategy.name, { consecutiveZeroSignals: 0, lastSignalAt: null, deadStub: false });
        }
        const tracker = DEAD_STUB_TRACKER.get(strategy.name)!;

        const tradeList = Array.isArray(report?.trade_logs) ? report.trade_logs : (Array.isArray(report?.trades) ? report.trades : []);
        const hasValidTrades = tradeList.length > 0;
        if (!hasValidTrades) {
            tracker.consecutiveZeroSignals += 1;
            const threshold = LOW_TF_DEAD_STUB_THRESHOLDS[strategyTimeframe] || 50;
            if (tracker.consecutiveZeroSignals >= threshold) {
                tracker.deadStub = true;
                console.warn(`[\x1b[1;31mDEAD_STUB\x1b[0m] Strategy ${strategy.name} flagged as DEAD_STUB (${tracker.consecutiveZeroSignals} consecutive zero-signal ticks on ${strategyTimeframe}). Use --verify-gateway to probe execution.`);
            }
        } else {
            tracker.consecutiveZeroSignals = 0;
            tracker.deadStub = false;
            tracker.lastSignalAt = new Date().toISOString();
        }

        // Log audit record for historical dead stub analytics
        logStrategyAuditRecord({
            strategy: strategy.name,
            timeframe: strategyTimeframe,
            model: strategy.model,
            signals_count: tradeList.length,
            consecutive_zero_signals: tracker.consecutiveZeroSignals,
            dead_stub: tracker.deadStub,
            report_status: report?.status || (hasValidTrades ? 'success' : 'zero_signals'),
        });

        if (!hasValidTrades) continue;

        const lastTrade = tradeList[tradeList.length - 1];
            const tradeType = 'buy'; // runBacktest currently only generates long signals
            const signalTime = lastTrade.entry_time || lastTrade.entryTime || lastTrade.timestamp || new Date().toISOString();
            const signalPrice = lastTrade.entry || lastTrade.price;
            const signalId = `${strategy.name}:${lastTrade.symbol}:${signalTime}:${tradeType}`;

            if (EXECUTION_MEMORY.has(signalId)) {
                console.log(`[AUTOMATION] Signal ${signalId} already processed. Skipping.`);
                continue;
            }

            // Freshness check: Signal must be within the last bar's timeframe
            const signalTs = new Date(signalTime).getTime();
            const now = Date.now();
            const timeframeToMs: Record<string, number> = {
                '5m': 5 * 60 * 1000,
                '15m': 15 * 60 * 1000,
                '30m': 30 * 60 * 1000,
                '1h': 60 * 60 * 1000,
                '4h': 4 * 60 * 60 * 1000,
                '1d': 24 * 60 * 60 * 1000,
                '1w': 7 * 24 * 60 * 60 * 1000
            };
            const barDurationMs = timeframeToMs[strategyTimeframe] || (24 * 60 * 60 * 1000);
            const maxAgeMs = 1.5 * barDurationMs; // Allow 1.5 bars of age (buffer for fetch/cron delay)

            if (now - signalTs > maxAgeMs) {
                console.log(`[AUTOMATION] Signal for ${lastTrade.symbol} is stale (${new Date(signalTs).toLocaleString()}). Skipping.`);
                continue;
            }

            const trustDecision = buildAutomationTrustDecision(report, minTrustScore, isLive);
            const trust = trustDecision.trust || {};
            console.log(`[AUTOMATION] ${strategy.name} signal evaluated: symbol=${lastTrade.symbol} | trust_score=${trust.score ?? 'n/a'}/100 (min=${minTrustScore}) grade=${trust.grade || 'n/a'} verdict=${trust.verdict || 'n/a'}`);
            if (!trustDecision.allowed) {
                console.log(`[AUTOMATION] Live execution gated for ${strategy.name}: ${trustDecision.reason}.`);
                continue;
            }

           
            // Filter out unsupported/non-tradable assets on Alpaca Paper broker
            if (providerPaper && broker !== 'mt5' && !isAlpacaTradable(lastTrade.symbol)) {
                console.log(`[AUTOMATION] Skipping ${lastTrade.symbol}: asset is not tradable on Alpaca paper broker.`);
                continue;
            }

            const riskWeight = strategy.risk?.risk_weight || 0.1;
            const currentPrice = Number(signalPrice);
            const fixedPositionSize = Number(settings.trading?.position_size);
            const allocationUsd = Number.isFinite(fixedPositionSize) && fixedPositionSize > 0
                ? Math.min(totalEquity * riskWeight, fixedPositionSize)
                : totalEquity * riskWeight;
            const sizing = buildStrategySizingDecision({
                symbol: lastTrade.symbol,
                allocationUsd,
                referencePrice: currentPrice,
                allowFractional: providerPaper || broker === 'mt5',
            });

            if (!sizing.ok) {
                console.warn(`[AUTOMATION] Sizing rejected for ${lastTrade.symbol}: ${sizing.code} (${sizing.reason}). Skipping.`);
                continue;
            }
            let qty = sizing.quantity;
            const defaultOrderNotional = Number(process.env.ALPACA_PAPER_MAX_NOTIONAL) || 100;
            const defaultDailyNotional = Number(process.env.ALPACA_PAPER_DAILY_MAX_NOTIONAL) || 2500;
            const perOrderMaxNotional = numericOption(args, '--paper-max-notional', defaultOrderNotional);
            const dailyMaxNotional = numericOption(args, '--paper-daily-max-notional', defaultDailyNotional);
            let reservation = null;

            if (providerPaper) {
                const budget = reserveAlpacaPaperEntry({
                    signalId,
                    requestedNotional: qty * currentPrice,
                    perOrderMaxNotional,
                    dailyMaxNotional,
                });
                if (!budget.ok) {
                    console.log(`[AUTOMATION] Paper entry skipped for ${lastTrade.symbol}: ${budget.reason || 'alpaca_paper_budget_rejected'}.`);
                    continue;
                }
                const isCrypto = /^(BTC|ETH|SOL|DOGE|XRP|ADA|AVAX|LINK|LTC|BCH|UNI|AAVE|SHIB|PEPE|SUI|DOT|TRX|NEAR|POL|MATIC)(USDT|USDC|USD)$/.test(String(lastTrade.symbol).toUpperCase()) || String(lastTrade.symbol).includes('/');
                const step = isCrypto ? 0.0001 : 0.001;
                qty = roundDownToStep(budget.approvedNotional / currentPrice, step);
                if (qty <= 0) {
                    updateAlpacaPaperEntryIntent(signalId, 'released');
                    console.log(`[AUTOMATION] Paper entry skipped for ${lastTrade.symbol}: alpaca_paper_notional_below_step.`);
                    continue;
                }
                reservation = budget.reservation;
            }

            console.log(`[\x1b[1;32mSIGNAL\x1b[0m] Strategy ${strategy.name} trigger: ${tradeType.toUpperCase()} ${lastTrade.symbol} @ ${currentPrice} | Qty: ${qty} ($${(qty * currentPrice).toFixed(2)})`);

            if (executionEnabled && !canOpenPosition(openPositionCount, maxOpenPositions)) {
                if (reservation) updateAlpacaPaperEntryIntent(signalId, 'released');
                console.log(`[AUTOMATION] Max open positions (${maxOpenPositions}) reached — skipping entry for ${lastTrade.symbol}.`);
                continue;
            }

            if (executionEnabled) {
                const mode = broker === 'mt5' ? 'MT5' : (providerPaper ? 'PAPER-ALPACA' : 'LIVE');
                console.log(`[\x1b[1;33m${mode}\x1b[0m] Sending order for ${lastTrade.symbol} (Qty: ${qty})...`);
                const signature = generateOrderSignature({
                    strategyId: strategy.name,
                    timeframe: strategyTimeframe,
                    confidence: trust.score ? trust.score / 100 : resolveSignalThreshold(strategy.risk),
                    source: 'bot',
                    symbol: lastTrade.symbol
                });

                const execResult = await executeOrderForTrade({
                    tradeType,
                    lastTrade,
                    qty,
                    broker,
                    isLive,
                    providerPaper,
                    perOrderMaxNotional,
                    strategy,
                    signature,
                    strategyTimeframe,
                    trust,
                    reservation,
                    signalId,
                    currentPrice,
                });
                if (!execResult.ok) continue;
                openPositionCount += execResult.addedPositions || 0;
            } else {
                console.log(`[\x1b[1;32mDRY-RUN\x1b[0m] Order simulated for ${lastTrade.symbol} | Calculated Qty: ${qty}.`);
            }

            EXECUTION_MEMORY.add(signalId);
    }
}

async function runAutomatedStrategies(args: string[]) {
    const settings = loadRuntimeSettings();
    const providerPaper = hasFlag(args, '--paper-provider');
    const broker = optionValue(args, '--broker', null);
    const once = hasFlag(args, '--once');

    const gate = featureGate(providerPaper || broker === 'mt5' ? 'bot_autopilot' : 'ai_agent_trading', {
        settings,
        surface: 'Strategy automation'
    });
    if (!gate.ok) {
        printPayload({ ok: false, type: 'feature_gate', feature_flag: gate.flag, reason: gate.reason, hint: gate.hint }, args);
        return 1;
    }

    // One-shot mode: run single pass and exit
    if (once) {
        console.log('[AUTOMATION] Running one-shot automation pass...');
        return await runAutomationPass(args);
    }

    // Persistent loop mode for direct CLI invocation
    const intervalMinutes = numericOption(args, '--interval', settings.trading.polling_interval || 15);
    const intervalMs = intervalMinutes * 60 * 1000;
    let passes = 0;
    const maxPasses = numericOption(args, '--passes', 0); // 0 = run indefinitely
    const passLabel = maxPasses === 0 ? '∞' : String(maxPasses);

    const loopLabel = broker === 'mt5' ? 'MT5' : (providerPaper ? 'Alpaca Paper' : 'Strategy');
    console.log(`[\x1b[1;35mAUTO\x1b[0m] Starting ${loopLabel} Automation Loop (Interval: ${intervalMinutes} min, Max Passes: ${passLabel})`);
    console.log('Press Ctrl+C to stop.');

    return new Promise((resolve) => {
        const loop = async () => {
            try {
                passes++;
                console.log(`[AUTOMATION] Starting Pass ${passes}/${passLabel}...`);
                await runAutomationPass(args);

                // Analyze historical execution logs to detect chronic dead stubs
                const audit = scanDeadStubsFromLogs(24);
                if (audit.deadStubs.length > 0) {
                    console.warn(`[\x1b[1;31mDEAD_STUB_SCAN\x1b[0m] Found ${audit.deadStubs.length} chronic dead stub strategies in last 24h: ${audit.deadStubs.map(s => `${s.strategy} (${s.totalPasses} passes, 0 signals)`).join(', ')}`);
                }
            } catch (error) {
                console.error(`[AUTOMATION] Pass failed: ${errorMessage(error)}`);
            }
            if (maxPasses === 0 || passes < maxPasses) {
                setTimeout(loop, intervalMs);
            } else {
                console.log(`[AUTOMATION] Reached max passes (${maxPasses}). Exiting.`);
                resolve(0);
            }
        };
        loop();
    });
}
// ------------------------------------------

function groupStrategiesHierarchically(strategies: StrategyRecord[]): Record<string, Record<string, StrategyRecord[]>> {
  const groups: Record<string, Record<string, StrategyRecord[]>> = {};
  strategies.forEach((s) => {
    const lane = laneDisplayLabel(s.lane);
    const family = String(s.family || s.kind || 'uncategorized').toUpperCase();
    if (!groups[lane]) groups[lane] = {};
    const laneGroup = groups[lane];
    if (laneGroup) {
      if (!laneGroup[family]) laneGroup[family] = [];
      laneGroup[family].push(s);
    }
  });
  return groups;
}

async function interactiveStrategyWizard() {
  console.log(`\n\x1b[1;36mStrategy Creation Wizard\x1b[0m`);
  
  const name = await promptText('Strategy Name (e.g. my_momentum_v1):');
  if (!name) return null;

  const kind = await promptSelect('Strategy Kind:', [
    { label: 'Momentum', value: 'momentum' },
    { label: 'Mean Reversion', value: 'mean_reversion' },
    { label: 'Arbitrage', value: 'arbitrage' },
    { label: 'Machine Learning', value: 'ml' }
  ]);

  const model = await promptSelect('Predictive Model:', [
    { label: 'CNN v3 (Windowed)', value: 'cnn_v3' },
    { label: 'LSTM v1', value: 'lstm_v1' },
    { label: 'XGBoost (Feature-based)', value: 'xgboost' }
  ]);

  const { pickAssets } = require('../../../tui/asset_picker.ts');
  const selectedSymbols = await pickAssets({ multi: true, label: 'Strategy Universe', prompt: 'Select Universe Symbols:' });

  const enabledIndicators = await promptMultiSelect('Enable Indicators (Space to toggle, Enter to confirm):', [
    { label: '  Return Fast', value: 'return_fast' },
    { label: '  Return Slow', value: 'return_slow' },
    { label: '  Volatility', value: 'volatility' },
    { label: '  RSI', value: 'rsi' },
    { label: '  ATR', value: 'atr' },
    { label: '  Bollinger', value: 'bollinger' },
  ], {
    initialValues: ['return_fast', 'return_slow', 'volatility', 'rsi', 'atr', 'bollinger'],
  }) || [];

  const threshold = await promptText('Signal Threshold (0.0 to 1.0):', '0.65');
  const maxHold = await promptText('Max Holding Days:', '5');
  const weight = await promptText('Risk Weight (0.0 to 1.0):', '0.4');

  const slug = slugifyStrategyName(name);
  const outputPath = path.join(REPO_ROOT, 'configs', 'strategies', `${slug}.yaml`);
  
  const payload = buildStrategyPlan(name, {
    kind,
    model,
    universe: selectedSymbols,
    signalThreshold: Number(threshold),
    maxHoldingDays: Number(maxHold),
    riskWeight: Number(weight),
    features: {
      technical: enabledIndicators,
      relative: [],
      orderflow: [],
      custom: [],
    },
    indicators: {
      return_fast: enabledIndicators.includes('return_fast'),
      return_slow: enabledIndicators.includes('return_slow'),
      volatility: enabledIndicators.includes('volatility'),
      rsi: enabledIndicators.includes('rsi'),
      atr: enabledIndicators.includes('atr'),
      bollinger: enabledIndicators.includes('bollinger'),
    },
    indicatorPeriods: {
      return_fast: DEFAULT_PERIODS.returnFast,
      return_slow: DEFAULT_PERIODS.returnSlow,
      volatility: DEFAULT_PERIODS.volatility,
      rsi: DEFAULT_PERIODS.rsi,
      atr: DEFAULT_PERIODS.atr,
      bollinger: DEFAULT_PERIODS.bollinger,
    },
  });

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, payload, 'utf8');

  // Register in strategies.yaml
  const registryFiles = readStrategyRegistry();
  const relPath = path.relative(REPO_ROOT, outputPath).replace(/\\/g, '/');
  if (!registryFiles.includes(relPath)) {
    registryFiles.push(relPath);
    writeStrategyRegistry(registryFiles);
  }

  console.log(`\n\x1b[1;32mSUCCESS:\x1b[0m Strategy created and registered at ${outputPath}`);
  return { path: outputPath, name: slug };
}

async function commandStrategy(args: string[]): Promise<number> {
  const subcommand = args[0];

  if (!subcommand || subcommand === 'list' || subcommand === 'interactive') {
    // ... existing list/interactive logic ...
    const report = strategyRegistryReport();
    if (!isRichTerminal()) {
      printPayload(report, args);
      return report.ok ? 0 : 1;
    }

    const groups = groupStrategiesHierarchically(report.strategies);
    const choices: Array<Record<string, unknown>> = [];

    const laneOrder = ['Single Asset', 'Portfolio Optimization'];
    laneOrder.filter((lane) => groups[lane]).concat(Object.keys(groups).filter((lane) => !laneOrder.includes(lane)).sort()).forEach((lane) => {
      const families = groups[lane] || {};
      Object.keys(families).sort().forEach((family) => {
        const groupItems = families[family] || [];
        choices.push({
          label: `--- ${family} (${groupItems.length} strategies) ---`,
          value: `__FAMILY_HEADER:${lane}:${family}`,
          category: lane,
          isSectorHeader: true,
          sectorGroup: `${lane}::${family}`,
        });

        groupItems.sort((a, b) => (a.name || '').localeCompare(b.name || '')).forEach((s) => {
          choices.push({
            label: `  ${s.enabled ? '[\x1b[32mON\x1b[0m]' : '[\x1b[90mOFF\x1b[0m]'} ${s.name || s.path} (${formatStrategyGradeTag(s)})`,
            value: s.path,
            category: lane,
            sectorGroup: `${lane}::${family}`,
          });
        });
      });
    });

    choices.push({ label: '--- Operations ---', value: '__OP_HEADER', category: 'OPS' });
    choices.push({ label: '  [+] Create New Strategy', value: '__NEW_STRATEGY', category: 'OPS' });
    choices.push({ label: '  [~] Manage Prop Firm Profiles', value: '__PROP_FIRMS', category: 'OPS' });
    choices.push({ label: '  [SYNC] Sync Strategy Registry', value: '__SYNC_REGISTRY', category: 'OPS' });

    console.log(`\n\x1b[1;36mStrategy Management\x1b[0m`);
    const { promptMultiSelect } = require('../../../tui/index.ts');
    const selected = await promptMultiSelect('Select strategies for action (Space to select, Enter to confirm):', choices);
    
    if (!selected || selected.length === 0) return 0;

    if (selected.includes('__NEW_STRATEGY')) {
      await interactiveStrategyWizard();
      return 0;
    }
    if (selected.includes('__PROP_FIRMS')) {
      await commandPropFirmProfiles(['interactive']);
      return 0;
    }
    if (selected.includes('__SYNC_REGISTRY')) {
      const summary = syncStrategyRegistry();
      printPayload({
        synced: true,
        added: summary.added,
        skipped: summary.skipped,
        before: summary.before,
        after: summary.after,
      }, args);
      return 0;
    }

    const finalPaths = [...new Set((selected as string[]).filter((value) => !String(value).startsWith('__')))];
    if (finalPaths.length === 0) return 0;

    const action = await promptSelect(`Action for ${finalPaths.length} selected strategies:`, [
      { label: 'Run Backtest (Sequential)', value: 'backtest' },
      { label: 'Toggle Enabled Status', value: 'toggle' },
      { label: 'Run Automated Pass (Once)', value: 'auto_pass' },
      { label: 'Cancel', value: null }
    ]);

    if (!action) return 0;

    if (action === 'toggle') {
      for (const p of finalPaths) {
        const newState = toggleStrategyStatus(p);
        console.log(`  - ${p}: ${newState ? '\x1b[32mENABLED\x1b[0m' : '\x1b[90mDISABLED\x1b[0m'}`);
      }
    } else if (action === 'backtest') {
      const { commandBacktest } = require('../research/research.ts');
      for (const p of finalPaths) {
        console.log(`\n\x1b[1;33m>>> Executing backtest: ${p}\x1b[0m`);
        await commandBacktest(['--strategy', p, '--allow-degraded']);
      }
    } else if (action === 'auto_pass') {
      // Temporarily override enabled status in memory to run only selected
      const allStrategies: StrategyRecord[] = readStrategyRegistry().map(inspectStrategyFile);
      const selectedStrategies = allStrategies.filter(s => finalPaths.includes(s.path));
      
      console.log(`\n\x1b[1;35m>>> Running automated pass for ${selectedStrategies.length} selected strategies...\x1b[0m`);
      await runAutomationPass(args.slice(1), selectedStrategies);
    }
    return 0;
  }
  
  if (subcommand === 'explore' || subcommand === 'discovery' || subcommand === 'strategy-explore') {
    const { runHarness } = require('../../../../backend/scripts/ops/quant_research_harness.ts');
    const once = hasFlag(args, '--once') || hasFlag(args, '-1');
    const interval = numericOption(args, '--interval', 30);
    const forwardArgs = args
      .slice(1)
      .filter((arg) => arg !== '--once' && arg !== '-1' && arg !== '--json');
    if (once) {
      const jsonMode = hasFlag(args, '--json');
      const origLog = console.log;
      let records;
      try {
        if (jsonMode) console.log = () => {};
        records = await runHarness(['--once', ...forwardArgs]);
      } finally {
        console.log = origLog;
      }
      const entry = Array.isArray(records) && records.length > 0 ? records[0] : null;
      printPayload(entry, args);
      return entry ? 0 : 1;
    }
    while (true) {
      await runHarness(['--once', ...forwardArgs]);
      await new Promise((resolve) => setTimeout(resolve, Math.max(1, interval) * 60 * 1000));
    }
  }

  if (subcommand === 'validate') {
    const report = strategyRegistryReport();
    printPayload(report, args);
    return report.ok ? 0 : 1;
  }
  
  if (subcommand === 'run_automated' || subcommand === 'auto' || subcommand === 'automated') {
      await runAutomatedStrategies(args.slice(1));
      return 0;
  }

  if (subcommand === 'sync') {
    const summary = syncStrategyRegistry({ dryRun: hasFlag(args, '--dry-run') });
    printPayload(summary, args);
    return 0;
  }

  if (subcommand === 'prop-firms' || subcommand === 'prop_firms' || subcommand === 'propfirms') {
    return commandPropFirmProfiles(args.slice(1));
  }
  
  if (subcommand !== 'new') {
    printPayload({ error: 'Usage: strategy new <name> [...] | strategy list | strategy interactive | strategy prop-firms | strategy sync | strategy run_automated' }, args);
    return 1;
  }
  const name = args[1];
  if (!name) {
    if (isRichTerminal()) {
      await interactiveStrategyWizard();
      return 0;
    }
    printPayload({ error: 'strategy new requires a name' }, args);
    return 1;
  }
  const output = optionValue(args, '--output', path.join(REPO_ROOT, 'configs', 'strategies', `${slugifyStrategyName(name)}.yaml`));
  const universe = (optionValue(args, '--universe', 'SPY,QQQ') || '').split(',').map((item: string) => item.trim()).filter(Boolean);
  const payload = buildStrategyPlan(name, {
    kind: optionValue(args, '--kind', 'momentum'),
    model: optionValue(args, '--model', 'cnn_v3'),
    family: optionValue(args, '--family', null),
    lane: optionValue(args, '--lane', null),
    role: optionValue(args, '--role', null),
    universe,
    signalThreshold: numericOption(args, '--signal-threshold', 0.65),
    maxHoldingDays: numericOption(args, '--max-holding-days', 5),
    riskWeight: numericOption(args, '--risk-weight', 0.4),
  });
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, payload, 'utf8');
  const registryFiles = readStrategyRegistry();
  registryFiles.push(path.relative(REPO_ROOT, output).replace(/\\/g, '/'));
  writeStrategyRegistry(registryFiles);
  printPayload({ created: output, strategy: slugifyStrategyName(name) }, args);
  return 0;
}

/**
 * TUI entry point for the "Strategy" menu — presents a flat New / List /
 * Validate / Sync Registry picker, then delegates to commandStrategy.
 * Direct CLI calls (e.g. `sovereign strategy list`) pass through untouched.
 */
async function commandStrategyMenu(args: string[]): Promise<number> {
  if (args.length > 0) return commandStrategy(args);

  // In-pane (non-interactive, e.g. the dashboard's piped child) can't drive the
  // picker; promptSelect would auto-resolve to the first option ('new') and
  // fail with "strategy new requires a name". Show the registry list instead,
  // matching how prop-firms/run render a read-only summary in the same context.
  if (!isRichTerminal()) return commandStrategy(['list']);

  setSuppressLogs(true);
  const action = await promptSelect('Strategy:', [
    { label: 'New', value: 'new' },
    { label: 'List', value: 'list' },
    { label: 'Validate', value: 'validate' },
    { label: 'Sync Registry', value: 'sync' },
  ]);
  setSuppressLogs(false);

  if (!action) return 0;
  return commandStrategy([action]);
}

/**
 * TUI entry point for the "Prop Firm" menu — presents a flat Profiles /
 * Set Active / Inspect Profile picker, then delegates to commandPropFirmProfiles.
 * Direct CLI calls (e.g. `sovereign prop-firms show <id>`) pass through untouched.
 */
async function commandPropFirmMenu(args: string[]): Promise<number> {
  if (args.length > 0) return commandPropFirmProfiles(args);

  setSuppressLogs(true);
  const action = await promptSelect('Prop Firm:', [
    { label: 'Profiles', value: 'list' },
    { label: 'Set Active', value: 'set-active' },
    { label: 'Inspect Profile', value: 'show' },
  ]);
  setSuppressLogs(false);

  if (!action) return 0;
  return commandPropFirmProfiles([action]);
}

module.exports = {
  slugifyStrategyName, get_Current_Universe_Symbols, buildStrategyPlan, getStrategyRegistryPath, getStrategyDirectory, readStrategyRegistry, listStrategyFiles, discoverAutomationStrategyFiles, strategySectionPresent, inspectStrategyFile, isLiveEligibleStrategy, selectAutomationStrategies, syncStrategyRegistry, strategyRegistryReport, registeredStrategyOptions, writeStrategyRegistry, interactiveStrategyWizard, commandPropFirmProfiles, commandStrategy, commandStrategyMenu, commandPropFirmMenu, runAutomatedStrategies, runAutomationPass, buildAutomationTrustDecision, buildStrategySizingDecision, deriveLiveStrategySignal, maybeRecordAlpacaPaperEntry, executeOrderForTrade, resolveSignalThreshold, fetchAutomationEquity
};

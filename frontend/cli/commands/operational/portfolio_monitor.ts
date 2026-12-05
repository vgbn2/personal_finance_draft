'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { optionValue, hasFlag, numericOption, printPayload } = require('../../lib/utils.ts');
const { runGatewayCommand } = require('../../../../backend/services/runtime/backend_bridge.ts');
const { parseYamlRecursive } = require('../../../../backend/services/runtime/config_loader.ts');
const { writeJson } = require('../../../../backend/research/contracts/analysis/validation.ts');
const { REPO_ROOT, STORAGE_DATA_DIR } = require('../../../../backend/services/runtime/paths.ts');
const { errorCode, writeServiceHeartbeat } = require('../../../../backend/services/runtime/service_heartbeat.ts');
const {
  normalizeAlpacaPortfolioScope,
} = require('../../../../backend/execution/brokers/alpaca_portfolio_scope.ts');

const PORTFOLIO_MONITOR_STATUS_PATH = path.join(
  STORAGE_DATA_DIR,
  'cache',
  'portfolio_monitor_status.json',
);
const DEFAULT_RISK_CONFIG_PATH = path.join(REPO_ROOT, 'configs', 'trading', 'risk_management.yaml');
const DEFAULT_PORTFOLIO_SCOPE = 'both';
const DEFAULT_ALPACA_SCOPE = 'paper';
const PORTFOLIO_SCOPES = Object.freeze(['live', 'live_paper', 'both']);

const DEFAULT_THRESHOLDS = Object.freeze({
  max_position_notional: 50000,
  max_gross_exposure: 200000,
  max_net_exposure: 100000,
  max_drawdown: 0.30,
});

interface PortfolioPosition {
  symbol?: string;
  assetId?: string;
  marketValue?: number;
  quantity?: number;
  averagePrice?: number;
}

interface PortfolioBroker {
  name?: string;
  status?: string;
  error?: unknown;
}

interface PortfolioThresholds {
  max_position_notional: number;
  max_gross_exposure: number;
  max_net_exposure: number;
  max_drawdown: number;
}

interface AggregatePortfolioBucket {
  total_equity: number;
  total_usd: number;
  positions: PortfolioPosition[];
  brokers: PortfolioBroker[];
}

interface PreviousMonitorStatus {
  portfolio_scope?: string;
  peak_equity?: number;
  peak_equity_brokers?: string[];
  connected_brokers?: string[];
  drawdown?: number;
  cycle?: number;
  error?: unknown;
  error_code?: unknown;
  stopped_signal?: unknown;
  [key: string]: unknown;
}

interface RiskBreach {
  code: string;
  severity: string;
  symbol?: string;
  actual?: number;
  limit?: number;
  broker?: string;
  error_code?: string | null;
}

interface RiskAssessment {
  ok: boolean;
  status: string;
  checked_at: string;
  error?: string;
  portfolio_scope?: string;
  equity?: number;
  cash?: number;
  peak_equity?: number;
  drawdown?: number;
  gross_exposure?: number;
  net_exposure?: number;
  position_count?: number;
  connected_brokers?: string[];
  peak_equity_brokers?: string[];
  degraded_valuation?: boolean;
  broker_count?: number;
  thresholds?: PortfolioThresholds;
  breaches: RiskBreach[];
}

function finiteNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function positiveNumber(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function loadRiskThresholds(configPath = DEFAULT_RISK_CONFIG_PATH, env: NodeJS.ProcessEnv = process.env): PortfolioThresholds {
  let configured: Record<string, unknown> = {};
  try {
    const lines = fs.readFileSync(configPath, 'utf8').split(/\r?\n/);
    const [parsed] = parseYamlRecursive(lines);
    configured = (parsed as { risk?: Record<string, unknown> }).risk || {};
  } catch (_) {
    // Defaults keep the monitor useful when a deployment mounts no config file.
  }

  return {
    max_position_notional: positiveNumber(
      env.MAX_POSITION_NOTIONAL || env.SOVEREIGN_MAX_POSITION_NOTIONAL,
      positiveNumber(configured.max_position_notional, DEFAULT_THRESHOLDS.max_position_notional),
    ),
    max_gross_exposure: positiveNumber(
      env.MAX_GROSS_EXPOSURE || env.SOVEREIGN_MAX_GROSS_EXPOSURE,
      positiveNumber(configured.max_gross_exposure, DEFAULT_THRESHOLDS.max_gross_exposure),
    ),
    max_net_exposure: positiveNumber(
      env.MAX_NET_EXPOSURE || env.SOVEREIGN_MAX_NET_EXPOSURE,
      positiveNumber(configured.max_net_exposure, DEFAULT_THRESHOLDS.max_net_exposure),
    ),
    max_drawdown: positiveNumber(
      env.MAX_ALLOWED_DRAWDOWN || env.SOVEREIGN_MAX_DRAWDOWN,
      positiveNumber(configured.max_drawdown, DEFAULT_THRESHOLDS.max_drawdown),
    ),
  };
}

function positionMarketValue(position: PortfolioPosition | null | undefined): number {
  if (Number.isFinite(Number(position && position.marketValue))) {
    return Number(position?.marketValue);
  }
  const quantity = finiteNumber(position && position.quantity);
  const averagePrice = finiteNumber(position && position.averagePrice);
  return quantity * averagePrice;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasFiniteNumber(object: Record<string, unknown>, field: string): boolean {
  const value = object[field];
  return value !== null && value !== '' && Number.isFinite(Number(value));
}

function isAggregateBucket(value: unknown): value is AggregatePortfolioBucket {
  return isObject(value)
    && hasFiniteNumber(value, 'total_equity')
    && hasFiniteNumber(value, 'total_usd')
    && Array.isArray(value.positions)
    && Array.isArray(value.brokers);
}

function isInternalPaperBucket(value: unknown): boolean {
  return isObject(value)
    && hasFiniteNumber(value, 'virtual_balance')
    && hasFiniteNumber(value, 'starting_balance')
    && hasFiniteNumber(value, 'open_positions')
    && hasFiniteNumber(value, 'open_cost')
    && hasFiniteNumber(value, 'equity_marked_at_cost')
    && Array.isArray(value.positions);
}

function normalizePortfolioScope(value: unknown, fallback: string | null = null): string | null {
  const normalized = String(value ?? '').trim().toLowerCase().replace(/-/g, '_');
  if (PORTFOLIO_SCOPES.includes(normalized)) return normalized;
  return fallback;
}

function combineAggregateBuckets(live: AggregatePortfolioBucket, livePaper: AggregatePortfolioBucket): AggregatePortfolioBucket {
  return {
    total_equity: finiteNumber(live.total_equity) + finiteNumber(livePaper.total_equity),
    total_usd: finiteNumber(live.total_usd) + finiteNumber(livePaper.total_usd),
    positions: [...live.positions, ...livePaper.positions],
    brokers: [...live.brokers, ...livePaper.brokers],
  };
}

function normalizePortfolioSnapshot(
  payload: unknown,
  requestedScope: string | null = DEFAULT_PORTFOLIO_SCOPE,
): { ok: true; scope: string; snapshot: AggregatePortfolioBucket } | { ok: false; error: string } {
  const scope = normalizePortfolioScope(requestedScope);
  if (!scope) return { ok: false, error: 'invalid_portfolio_monitor_scope' };
  if (!isObject(payload)) {
    return { ok: false, error: 'portfolio_snapshot_unavailable' };
  }
  if (payload.ok === false) {
    return { ok: false, error: typeof payload.error === 'string' && payload.error ? payload.error : 'portfolio_snapshot_unavailable' };
  }

  const bucketNames = ['live', 'live_paper', 'paper'];
  const hasBucketedShape = bucketNames.some((name) => Object.hasOwn(payload, name));
  if (hasBucketedShape) {
    if (!bucketNames.every((name) => Object.hasOwn(payload, name))
      || !isAggregateBucket(payload.live)
      || !isAggregateBucket(payload.live_paper)
      || !isInternalPaperBucket(payload.paper)) {
      return { ok: false, error: 'invalid_aggregate_portfolio_schema' };
    }
    const snapshot = scope === 'live'
      ? payload.live
      : (scope === 'live_paper'
        ? payload.live_paper
        : combineAggregateBuckets(payload.live, payload.live_paper));
    return { ok: true, scope, snapshot };
  }

  if (isAggregateBucket(payload)) {
    return { ok: true, scope: 'legacy_flat', snapshot: payload };
  }
  return { ok: false, error: 'invalid_aggregate_portfolio_schema' };
}

function buildRiskAssessment(
  payload: unknown,
  previousStatus: PreviousMonitorStatus = {},
  thresholds: PortfolioThresholds = DEFAULT_THRESHOLDS,
  now = Date.now(),
  portfolioScope: string | null = DEFAULT_PORTFOLIO_SCOPE,
): RiskAssessment {
  const normalized = normalizePortfolioSnapshot(payload, portfolioScope);
  if (!normalized.ok) {
    return {
      ok: false,
      status: 'error',
      checked_at: new Date(now).toISOString(),
      error: normalized.error,
      breaches: [{ code: 'portfolio_unavailable', severity: 'critical' }],
    };
  }

  const snapshot = normalized.snapshot;
  const positions = Array.isArray(snapshot.positions) ? snapshot.positions : [];
  const brokers = Array.isArray(snapshot.brokers) ? snapshot.brokers : [];
  const equity = finiteNumber(snapshot.total_equity);
  const cash = finiteNumber(snapshot.total_usd);
  const values = positions.map((position) => positionMarketValue(position));
  const grossExposure = values.reduce((sum, value) => sum + Math.abs(value), 0);
  const netExposure = values.reduce((sum, value) => sum + value, 0);

  const connectedBrokers = brokers
    .filter((broker) => broker && broker.status === 'connected' && typeof broker.name === 'string')
    .map((broker) => broker.name as string);

  const brokerErrors: RiskBreach[] = brokers
    .filter((broker) => broker && broker.status !== 'connected')
    .map((broker) => ({
      code: 'broker_unavailable',
      severity: 'warning',
      broker: String(broker.name || 'unknown'),
      error_code: broker.error ? errorCode(broker.error) : null,
    }));

  const scopeChanged = previousStatus.portfolio_scope
    && previousStatus.portfolio_scope !== normalized.scope;
  const previousPeak = scopeChanged
    ? 0
    : finiteNumber(previousStatus.peak_equity);
  const peakEquity = Math.max(previousPeak, equity);

  // State invariant: track broker set composition at peak equity to isolate genuine drawdowns from single-broker connectivity dropouts
  const peakEquityBrokers = scopeChanged || !previousStatus.peak_equity_brokers
    ? (equity >= previousPeak && connectedBrokers.length > 0 ? connectedBrokers : (previousStatus.connected_brokers || connectedBrokers))
    : (equity >= previousPeak && connectedBrokers.length > 0 ? connectedBrokers : previousStatus.peak_equity_brokers);

  const missingPeakBrokers = peakEquityBrokers.filter((name) => !connectedBrokers.includes(name));
  const hasDegradedBrokerLedger = (missingPeakBrokers.length > 0 && brokerErrors.some((b) => missingPeakBrokers.includes(b.broker ?? '')))
    || (equity === 0 && brokerErrors.length > 0 && peakEquity > 0);

  const drawdown = hasDegradedBrokerLedger
    ? (finiteNumber(previousStatus.drawdown) || 0)
    : (peakEquity > 0 ? Math.max(0, (peakEquity - equity) / peakEquity) : 0);
  const breaches: RiskBreach[] = [];

  positions.forEach((position, index) => {
    const notional = Math.abs(values[index] ?? 0);
    if (notional > thresholds.max_position_notional) {
      breaches.push({
        code: 'max_position_notional',
        severity: 'critical',
        symbol: String(position.symbol || position.assetId || 'unknown'),
        actual: notional,
        limit: thresholds.max_position_notional,
      });
    }
  });
  if (grossExposure > thresholds.max_gross_exposure) {
    breaches.push({ code: 'max_gross_exposure', severity: 'critical', actual: grossExposure, limit: thresholds.max_gross_exposure });
  }
  if (Math.abs(netExposure) > thresholds.max_net_exposure) {
    breaches.push({ code: 'max_net_exposure', severity: 'critical', actual: Math.abs(netExposure), limit: thresholds.max_net_exposure });
  }
  if (!hasDegradedBrokerLedger && drawdown > thresholds.max_drawdown) {
    breaches.push({ code: 'max_drawdown', severity: 'critical', actual: drawdown, limit: thresholds.max_drawdown });
  }

  breaches.push(...brokerErrors);
  if (brokers.length > 0 && connectedBrokers.length === 0) {
    breaches.push({ code: 'no_connected_brokers', severity: 'critical' });
  }

  const criticalCount = breaches.filter((breach) => breach.severity === 'critical').length;
  return {
    ok: criticalCount === 0,
    status: criticalCount > 0 ? 'breach' : (breaches.length > 0 ? 'warning' : 'healthy'),
    checked_at: new Date(now).toISOString(),
    portfolio_scope: normalized.scope,
    equity,
    cash,
    peak_equity: peakEquity,
    drawdown,
    gross_exposure: grossExposure,
    net_exposure: netExposure,
    position_count: positions.length,
    connected_brokers: connectedBrokers,
    peak_equity_brokers: peakEquityBrokers,
    degraded_valuation: hasDegradedBrokerLedger,
    broker_count: brokers.length,
    thresholds: { ...thresholds },
    breaches,
  };
}

function readPreviousStatus(statusPath = PORTFOLIO_MONITOR_STATUS_PATH): PreviousMonitorStatus {
  try {
    return JSON.parse(fs.readFileSync(statusPath, 'utf8')) as PreviousMonitorStatus;
  } catch (_) {
    return {};
  }
}

interface PortfolioCycleOptions {
  previousStatus?: PreviousMonitorStatus;
  thresholds?: PortfolioThresholds;
  now?: number;
  fetchPortfolio: () => Promise<unknown>;
  portfolioScope?: string | null;
}

async function runPortfolioMonitorCycle(options: PortfolioCycleOptions): Promise<RiskAssessment> {
  const previousStatus = options.previousStatus || {};
  const thresholds = options.thresholds || DEFAULT_THRESHOLDS;
  const now = options.now || Date.now();
  try {
    const snapshot = await options.fetchPortfolio();
    return buildRiskAssessment(
      snapshot,
      previousStatus,
      thresholds,
      now,
      options.portfolioScope,
    );
  } catch (error) {
    return buildRiskAssessment(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      previousStatus,
      thresholds,
      now,
      options.portfolioScope,
    );
  }
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function portfolioMonitorExitCode(assessment: RiskAssessment | null | undefined) {
  return assessment && assessment.ok ? 0 : 1;
}

function sanitizedStatusPatch(patch: Record<string, unknown>) {
  const result: Record<string, unknown> = { ...patch };
  if (Object.hasOwn(result, 'error')) {
    result.error = result.error ? errorCode(result.error) : null;
  }
  return result;
}

interface PortfolioLoopOptions {
  once?: boolean;
  intervalSecs: number;
  nowMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
  fetchPortfolio: () => Promise<unknown>;
  publishStatus?: (patch: Record<string, unknown>, publication?: { attempted?: boolean; clearTransient?: boolean }) => void;
  onCycle?: (assessment: RiskAssessment & { cycle: number }) => void;
  maxCycles?: number | null;
  initialStatus?: PreviousMonitorStatus;
  thresholds?: PortfolioThresholds;
  portfolioScope?: string | null;
}

async function runPortfolioMonitorLoop(options: PortfolioLoopOptions) {
  const once = options.once === true;
  const intervalSecs = options.intervalSecs;
  const nowMs = options.nowMs || (() => Date.now());
  const wait = options.sleep || sleep;
  const fetchPortfolio = options.fetchPortfolio;
  const publishStatus = options.publishStatus || (() => {});
  const onCycle = options.onCycle || (() => {});
  const maxCycles = Number.isInteger(options.maxCycles) && (options.maxCycles ?? 0) > 0
    ? (options.maxCycles as number)
    : null;
  let status: PreviousMonitorStatus = { ...(options.initialStatus || {}) };
  let cycle = finiteNumber(status.cycle);
  let cyclesRun = 0;
  let assessment: RiskAssessment | null = null;

  /* eslint-disable no-await-in-loop */
  for (;;) {
    cycle += 1;
    cyclesRun += 1;
    publishStatus({ status: 'polling', cycle }, { attempted: false });
    assessment = await runPortfolioMonitorCycle({
      previousStatus: status,
      thresholds: options.thresholds ?? DEFAULT_THRESHOLDS,
      fetchPortfolio,
      now: nowMs(),
      portfolioScope: options.portfolioScope ?? DEFAULT_PORTFOLIO_SCOPE,
    });
    const nextRunAt = once
      ? null
      : new Date(nowMs() + intervalSecs * 1000).toISOString();
    const currentStatus = {
      ...assessment,
      cycle,
      next_run_at: nextRunAt,
    };
    status = { ...status, ...currentStatus };
    if (!assessment.error) {
      delete status.error;
      delete status.error_code;
    }
    delete status.stopped_signal;
    publishStatus(currentStatus, { attempted: true, clearTransient: true });
    onCycle({ cycle, ...assessment });
    if (once || (maxCycles !== null && cyclesRun >= maxCycles)) break;
    await wait(intervalSecs * 1000);
  }
  /* eslint-enable no-await-in-loop */

  return { assessment, cycle, status };
}

async function commandPortfolioMonitor(args: string[]) {
  const once = hasFlag(args, '--once');
  const intervalSecs = Math.max(5, numericOption(
    args,
    '--interval-secs',
    finiteNumber(process.env.PORTFOLIO_MONITOR_INTERVAL_SECS, 60),
  ));
  const timeoutMs = Math.max(1000, numericOption(
    args,
    '--timeout-ms',
    finiteNumber(process.env.PORTFOLIO_MONITOR_TIMEOUT_MS, 45000),
  ));
  const portfolioScope = normalizePortfolioScope(optionValue(
    args,
    '--scope',
    process.env.PORTFOLIO_MONITOR_SCOPE || DEFAULT_PORTFOLIO_SCOPE,
  ));
  const alpacaScope = normalizeAlpacaPortfolioScope(optionValue(
    args,
    '--alpaca-scope',
    process.env.PORTFOLIO_MONITOR_ALPACA_SCOPE || DEFAULT_ALPACA_SCOPE,
  ));
  if (!portfolioScope || !alpacaScope) {
    printPayload({
      ok: false,
      type: 'portfolio_monitor',
      error: !portfolioScope
        ? 'invalid_portfolio_monitor_scope'
        : 'invalid_alpaca_portfolio_scope',
    }, args);
    return 1;
  }
  const statusPath = optionValue(args, '--status-path', PORTFOLIO_MONITOR_STATUS_PATH);
  const thresholds = loadRiskThresholds(optionValue(args, '--risk-config', DEFAULT_RISK_CONFIG_PATH));
  let status = readPreviousStatus(statusPath);

  const publishStatus = (patch: Record<string, unknown>, publication: { attempted?: boolean; clearTransient?: boolean } = {}) => {
    const persistedPatch = sanitizedStatusPatch(patch);
    if (publication.clearTransient) {
      delete status.error;
      delete status.error_code;
      delete status.stopped_signal;
    }
    status = {
      ...status,
      ...persistedPatch,
      pid: process.pid,
      interval_secs: intervalSecs,
      updated_at: new Date().toISOString(),
    };
    writeJson(statusPath, status);
    try {
      const success = persistedPatch.status === 'healthy' || persistedPatch.ok === true;
      writeServiceHeartbeat('portfolio_monitor', {
        state: persistedPatch.status === 'stopped' ? 'stopped' : (persistedPatch.status === 'polling' ? 'running' : (success ? 'healthy' : 'degraded')),
        success,
        attempted: publication.attempted,
        error_code: persistedPatch.error_code || persistedPatch.error || null,
        next_run_at: persistedPatch.next_run_at || null,
      });
    } catch (_) {
      // Monitoring publication must not change portfolio-monitor behavior.
    }
  };
  const stop = (signal: string) => {
    try { publishStatus({ status: 'stopped', stopped_signal: signal }, { attempted: false }); } catch (_) {}
    process.exit(0);
  };
  process.once('SIGINT', () => stop('SIGINT'));
  process.once('SIGTERM', () => stop('SIGTERM'));

  const result = await runPortfolioMonitorLoop({
    once,
    intervalSecs,
    thresholds,
    portfolioScope,
    initialStatus: status,
    fetchPortfolio: () => runGatewayCommand([
      'aggregate_portfolio',
      '--json',
      '--alpaca-scope',
      alpacaScope,
    ], { timeout: timeoutMs }),
    publishStatus,
    onCycle: (assessment) => {
      if (!once) console.log(JSON.stringify({ type: 'portfolio_monitor_cycle', ...assessment }));
    },
  });

  if (once) printPayload({ type: 'portfolio_monitor', cycle: result.cycle, ...result.assessment }, args);
  return portfolioMonitorExitCode(result.assessment);
}

module.exports = {
  PORTFOLIO_MONITOR_STATUS_PATH,
  DEFAULT_RISK_CONFIG_PATH,
  DEFAULT_THRESHOLDS,
  DEFAULT_PORTFOLIO_SCOPE,
  DEFAULT_ALPACA_SCOPE,
  PORTFOLIO_SCOPES,
  loadRiskThresholds,
  normalizePortfolioScope,
  combineAggregateBuckets,
  normalizePortfolioSnapshot,
  buildRiskAssessment,
  runPortfolioMonitorCycle,
  runPortfolioMonitorLoop,
  sanitizedStatusPatch,
  portfolioMonitorExitCode,
  commandPortfolioMonitor,
};

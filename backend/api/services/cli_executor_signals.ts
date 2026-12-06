import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const path = require('node:path') as typeof import('node:path');
const {
  REPO_ROOT,
  DEFAULT_MODEL_REPORT,
  DEFAULT_BACKTEST,
} = require('../../services/runtime/paths.ts') as {
  REPO_ROOT: string;
  DEFAULT_MODEL_REPORT: string;
  DEFAULT_BACKTEST: string;
};
const { calculateRollingFeatureFrame } = require('../../research/analytics/indicators/indicators.ts') as {
  calculateRollingFeatureFrame: (records: unknown[], window: number) => {
    features?: Array<{ key: string } & Record<string, unknown>>;
    [k: string]: unknown;
  };
};
const { compareModels } = require('../../research/analytics/ML_models/models.ts') as {
  compareModels: (featureFrame: Record<string, unknown>, options: { horizon: number; threshold: number }) => Record<string, unknown>;
};
const { parseScorecardOptions } = require('../../../frontend/cli/commands/research/scorecard.ts') as {
  parseScorecardOptions: (args: string[]) => { ok: boolean; tfConfigs: unknown[] };
};
const { buildCachedCombinedResearch } = require('../../../frontend/cli/commands/research/combined.ts') as {
  buildCachedCombinedResearch: (options: { assetId: string; decisionAt: string; timeframes: string }) => Promise<Record<string, unknown>>;
};
const { buildRecordedAppleShadow, RECORDED_AAPL_FIXTURE_ID } = require('../../research/analytics/analysis/services/equity_3m_shadow.ts') as {
  buildRecordedAppleShadow: () => Record<string, unknown>;
  RECORDED_AAPL_FIXTURE_ID: string;
};
const { buildAllRecordedShadowCatalog, ALL_RECORDED_FIXTURE_ID, filterShadowCatalog } = require('../../research/analytics/analysis/services/shadow_catalog.ts') as {
  buildAllRecordedShadowCatalog: () => unknown;
  ALL_RECORDED_FIXTURE_ID: string;
  filterShadowCatalog: (catalog: unknown, filter: { family: string; symbol: string; state: string }) => Record<string, unknown>;
};
const { isPathWithinAllowedRoots } = require('./input_validator.ts') as {
  isPathWithinAllowedRoots: (candidate: string) => boolean;
};

const {
  withCache,
  withScorecardCache,
  runScorecardWorker,
} = require('./cli_executor_cache.ts') as {
  withCache: <T extends Record<string, unknown>>(rawKey: unknown, producer: () => T) => T;
  withScorecardCache: (rawKey: unknown, producer: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>;
  runScorecardWorker: (args: string[]) => Promise<Record<string, unknown>>;
};
const {
  stringOrFallback,
  readJsonFile,
  parseLimit,
  finiteNumber,
  clamp,
  loadHistoryRecords,
} = require('./cli_executor_market.ts') as {
  stringOrFallback: ((value: unknown, fallback: string) => string) & ((value: unknown, fallback: null) => string | null);
  readJsonFile: (filePath: string) => Record<string, unknown> | null;
  parseLimit: (value: unknown) => number;
  finiteNumber: ((value: unknown) => number | null) & ((value: unknown, fallback: number) => number) & ((value: unknown, fallback: null) => number | null);
  clamp: (value: number, min: number, max: number) => number;
  loadHistoryRecords: (inputPath: string) => unknown[];
};

const DEFAULT_BACKTEST_REPORT = DEFAULT_BACKTEST;

const SIGNAL_REPORT_MAX_AGE_MS = (() => {
  const configured = Number.parseInt(process.env.SOVEREIGN_SIGNAL_REPORT_MAX_AGE_MS || '', 10);
  if (Number.isFinite(configured) && configured > 0) {
    return configured;
  }
  return 24 * 60 * 60 * 1000;
})();

interface SignalRequest {
  now: number;
  reportMaxAgeMs: number;
  modelPath: string;
  backtestPath: string;
  threshold: number;
  cacheKey: string;
}

interface SignalFreshness {
  fresh: boolean;
  ageMs: number | null;
  validUntil: string | null;
}

interface SignalReports {
  model: Record<string, unknown> | null;
  backtest: Record<string, unknown> | null;
}

interface ProjectedSignal {
  signal_id: string;
  symbol: string;
  model: unknown;
  family: unknown;
  implementation_status: unknown;
  trained: boolean;
  decision_ready: boolean;
  direction: string;
  confidence: number;
  threshold: number;
  active: boolean;
  expired: boolean;
  promoted: boolean;
  expected_value: number;
  hit_rate: number;
  trades: number;
  total_return: number;
  sharpe_like: number;
  source: string;
  as_of: unknown;
  valid_until: string | null;
  reason: string;
}

function directionFromReturn(value: unknown): 'long' | 'short' | 'neutral' {
  const num = finiteNumber(value, 0);
  if (num > 0) {
    return 'long';
  }
  if (num < 0) {
    return 'short';
  }
  return 'neutral';
}

function confidenceFromCandidate(candidate: Record<string, unknown> = {}): number {
  const hitRate = finiteNumber(candidate.hit_rate, 0.5);
  const expectancy = Math.abs(finiteNumber(candidate.expectancy, 0));
  const sharpeLike = Math.abs(finiteNumber(candidate.sharpe_like, 0));
  const returnStrength = Math.abs(finiteNumber(candidate.total_return, 0));
  const raw = (hitRate * 0.6) + (Math.min(expectancy * 12, 0.18)) + (Math.min(sharpeLike, 0.18)) + (Math.min(returnStrength, 0.14));
  return Number(clamp(raw, 0, 0.99).toFixed(4));
}

function selectedCandidate(entry: Record<string, unknown> = {}): Record<string, unknown> | null {
  const candidates = Array.isArray(entry.candidates) ? (entry.candidates as Record<string, unknown>[]) : [];
  if (!candidates.length) {
    return null;
  }
  return candidates.find((candidate) => candidate.model === entry.winner) || candidates[0] || null;
}

function backtestSummary(backtest: Record<string, unknown> | null = null): Record<string, unknown> {
  if (!backtest) {
    return {
      available: false,
      reason: 'latest_backtest_report_missing',
    };
  }
  const metrics = ((backtest.metrics || backtest.out_of_sample || {}) as Record<string, unknown>);
  return {
    available: true,
    source_mode: backtest.source_mode || null,
    generated_at: backtest.generated_at || null,
    strategy: backtest.strategy || null,
    model: backtest.model || null,
    timeframe: backtest.timeframe || null,
    threshold: finiteNumber(backtest.threshold),
    horizon: finiteNumber(backtest.horizon),
    period: backtest.period || null,
    metrics: {
      trades: finiteNumber(metrics.trades, 0),
      net_return: finiteNumber(metrics.net_return, 0),
      max_drawdown: finiteNumber(metrics.max_drawdown, 0),
      sharpe_ratio: finiteNumber(metrics.sharpe_ratio),
      hit_rate: finiteNumber(metrics.hit_rate, 0),
      expectancy: finiteNumber(metrics.expectancy, 0),
      expected_value: finiteNumber(metrics.expected_value, 0),
    },
  };
}

function resolveSignalRequest(
  query: Record<string, unknown>,
  runtime: { now?: number; reportMaxAgeMs?: number },
): SignalRequest {
  const now = runtime.now ?? Date.now();
  const reportMaxAgeMs = runtime.reportMaxAgeMs || SIGNAL_REPORT_MAX_AGE_MS;
  const modelPath = stringOrFallback(query.model_report, DEFAULT_MODEL_REPORT);
  const backtestPath = stringOrFallback(query.backtest_report, DEFAULT_BACKTEST_REPORT);
  const thresholdReport = readJsonFile(modelPath);
  const threshold = finiteNumber(query.threshold, null)
    ?? finiteNumber(thresholdReport?.threshold, 0.55);
  let runtimeCacheSuffix = '';
  if (runtime.now !== undefined) {
    runtimeCacheSuffix = `:${now}:${reportMaxAgeMs}`;
  }
  const cacheKey = `signal:${modelPath}:${backtestPath}:${threshold}:${String(query.input || 'latest')}${runtimeCacheSuffix}`;
  return { now, reportMaxAgeMs, modelPath, backtestPath, threshold, cacheKey };
}

function regenerateSignalModelReport(
  query: Record<string, unknown>,
  request: SignalRequest,
  modelReport: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!query.input || !modelReport
      || (Array.isArray(modelReport.per_symbol_winners) && modelReport.per_symbol_winners.length > 0)) {
    return modelReport;
  }

  const records = loadHistoryRecords(stringOrFallback(query.input, ''));
  if (records.length === 0) return modelReport;
  const featureFrame = calculateRollingFeatureFrame(records, 2);
  const featureCounts = new Map<string, number>();
  for (const feature of featureFrame.features || []) {
    featureCounts.set(feature.key, (featureCounts.get(feature.key) || 0) + 1);
  }
  const maxFeatureRows = Math.max(0, ...featureCounts.values());
  const requestHorizon = Math.max(
    1,
    Math.min(finiteNumber(modelReport.horizon, 5), maxFeatureRows - 1),
  );
  return {
    ...modelReport,
    source_mode: 'request_input',
    input: query.input,
    data_quality_ok: true,
    generated_at: new Date(request.now).toISOString(),
    ...compareModels(featureFrame, {
      horizon: requestHorizon,
      threshold: request.threshold,
    }),
  };
}

function signalReportFreshness(
  modelReport: Record<string, unknown> | null,
  request: SignalRequest,
): SignalFreshness {
  const generatedMs = Date.parse(String(modelReport?.generated_at || ''));
  let ageMs: number | null = null;
  if (Number.isFinite(generatedMs)) {
    ageMs = Math.max(0, request.now - generatedMs);
  }
  return {
    fresh: ageMs !== null && Number.isFinite(ageMs) && ageMs <= request.reportMaxAgeMs,
    ageMs,
    validUntil: Number.isFinite(generatedMs)
      ? new Date(generatedMs + request.reportMaxAgeMs).toISOString()
      : null,
  };
}

function signalReason(
  fresh: boolean,
  decisionReady: boolean,
  qualityApproved: boolean,
  active: boolean,
): string {
  if (!fresh) return 'source_report_expired';
  if (!decisionReady) return 'model_not_decision_ready';
  if (!qualityApproved) return 'data_quality_not_approved';
  if (active) {
    return 'candidate_above_threshold_not_promoted';
  }
  return 'candidate_for_review_not_promoted';
}

function projectSignalCandidate(
  entry: Record<string, unknown>,
  index: number,
  reports: SignalReports,
  request: SignalRequest,
  freshness: SignalFreshness,
): ProjectedSignal | null {
  const candidate = selectedCandidate(entry);
  if (!candidate) return null;
  const expectedValue = finiteNumber(candidate.expectancy, 0);
  const totalReturn = finiteNumber(candidate.total_return, 0);
  const confidence = confidenceFromCandidate(candidate);
  const decisionReady = candidate.trained === true && candidate.decision_ready === true;
  const qualityApproved = reports.model?.data_quality_ok === true
    && reports.backtest?.data_quality_ok === true;
  const active = freshness.fresh && decisionReady && qualityApproved
    && confidence >= request.threshold && expectedValue > 0;

  return {
    signal_id: `${String(candidate.symbol || entry.symbol || 'asset').toLowerCase()}-${String(candidate.model || 'model').toLowerCase()}-${index}`,
    symbol: String(candidate.symbol || entry.symbol || '').toUpperCase(),
    model: candidate.model || entry.winner || null,
    family: candidate.family || null,
    implementation_status: candidate.status || null,
    trained: candidate.trained === true,
    decision_ready: decisionReady,
    direction: directionFromReturn(expectedValue || totalReturn),
    confidence,
    threshold: request.threshold,
    active,
    expired: !freshness.fresh,
    promoted: false,
    expected_value: expectedValue,
    hit_rate: finiteNumber(candidate.hit_rate, 0),
    trades: finiteNumber(candidate.trades, 0),
    total_return: totalReturn,
    sharpe_like: finiteNumber(candidate.sharpe_like, 0),
    source: 'model_comparison',
    as_of: reports.model?.generated_at || reports.backtest?.generated_at || null,
    valid_until: freshness.validUntil,
    reason: signalReason(freshness.fresh, decisionReady, qualityApproved, active),
  };
}

function projectSignalCandidates(
  perSymbol: Record<string, unknown>[],
  reports: SignalReports,
  request: SignalRequest,
  freshness: SignalFreshness,
): ProjectedSignal[] {
  return perSymbol
    .map((entry, index) => projectSignalCandidate(entry, index, reports, request, freshness))
    .filter((signal): signal is ProjectedSignal => signal !== null)
    .sort((left, right) => (
      right.confidence - left.confidence || left.symbol.localeCompare(right.symbol)
    ));
}

function buildSignalStatusResponse(
  reports: SignalReports,
  perSymbol: Record<string, unknown>[],
  signals: ProjectedSignal[],
  request: SignalRequest,
  freshness: SignalFreshness,
): Record<string, unknown> {
  return {
    ok: Boolean(reports.model && perSymbol.length),
    type: 'signal_status',
    schema_version: 2,
    source: 'model_comparison',
    generated_at: reports.model?.generated_at || null,
    source_mode: reports.model?.source_mode || null,
    threshold: request.threshold,
    active_signals: signals.filter((signal) => signal.active).length,
    candidate_signals: signals.length,
    promoted_signals: signals.filter((signal) => signal.promoted).length,
    source_report: {
      fresh: freshness.fresh,
      age_ms: freshness.ageMs,
      max_age_ms: request.reportMaxAgeMs,
      valid_until: freshness.validUntil,
    },
    signals,
    model: {
      available: Boolean(reports.model),
      winner: reports.model?.winner || null,
      candidate_count: Math.max(finiteNumber(reports.model?.candidate_count, 0), signals.length),
      feature_count: finiteNumber(reports.model?.feature_count, 0),
      families: Array.isArray(reports.model?.families) ? reports.model.families : [],
      data_quality_ok: reports.model?.data_quality_ok === true,
      trained_candidate_count: finiteNumber(reports.model?.trained_candidate_count, 0),
      decision_ready: reports.model?.decision_ready === true,
      decision_warning: reports.model?.decision_warning || null,
    },
    backtest: backtestSummary(reports.backtest),
    quality: {
      data_quality_ok: reports.model?.data_quality_ok === true
        && reports.backtest?.data_quality_ok === true,
      model_report_available: Boolean(reports.model),
      backtest_report_available: Boolean(reports.backtest),
      report_fresh: freshness.fresh,
      decision_ready_candidates: signals.filter((signal) => signal.decision_ready).length,
      promotion_required: true,
    },
  };
}

function signalStatus(
  query: Record<string, unknown> = {},
  runtime: { now?: number; reportMaxAgeMs?: number } = {},
): Record<string, unknown> {
  // Path containment guard: validates report file arguments remain inside allowed roots to prevent traversal.
  for (const field of ['input', 'model_report', 'backtest_report']) {
    if (query[field]) {
      const candidate = path.resolve(REPO_ROOT, String(query[field]));
      if (!isPathWithinAllowedRoots(candidate)) {
        return { ok: false, error: `Path traversal denied: ${field} outside allowed roots` };
      }
    }
  }
  const request = resolveSignalRequest(query, runtime);
  // What is it? Report-only cache wrapper for signalStatus.
  // What does it do? Caches disk report loading and regeneration while computing freshness and active-signal status against the live clock and reportMaxAgeMs.
  // Why is it needed? Caching the final freshness payload hides report expiry when Date.now() advances or reportMaxAgeMs changes between calls.
  const reports = withCache(request.cacheKey, () => ({
    model: regenerateSignalModelReport(query, request, readJsonFile(request.modelPath)),
    backtest: readJsonFile(request.backtestPath),
  })) as unknown as SignalReports;
  const freshness = signalReportFreshness(reports.model, request);
  const perSymbol = Array.isArray(reports.model?.per_symbol_winners)
    ? (reports.model.per_symbol_winners as Record<string, unknown>[])
    : [];
  const signals = projectSignalCandidates(perSymbol, reports, request, freshness);
  return buildSignalStatusResponse(reports, perSymbol, signals, request, freshness);
}

async function backendScorecard(query: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  if (String(query.schema || '') === '3') {
    if (String(query.fixture || '') === RECORDED_AAPL_FIXTURE_ID) return buildRecordedAppleShadow();
    if (String(query.fixture || '') === ALL_RECORDED_FIXTURE_ID) {
      return filterShadowCatalog(buildAllRecordedShadowCatalog(), {
        family: String(query.family || ''),
        symbol: String(query.symbol || ''),
        state: String(query.state || ''),
      });
    }
    return {
      ok: false,
      type: 'analysis_shadow',
      schema_version: 3,
      error_code: 'invalid_fixture',
      error: `schema 3 shadow requires fixture=${RECORDED_AAPL_FIXTURE_ID} or ${ALL_RECORDED_FIXTURE_ID}`,
    };
  }
  const family = stringOrFallback(query.family, '').toLowerCase();
  const direction = stringOrFallback(query.direction, '').toLowerCase();
  const timeframes = stringOrFallback(query.tf, '1h,4h,1d').toLowerCase();
  if (direction && !['long', 'short', 'neutral'].includes(direction)) {
    return { ok: false, type: 'scorecard', error_code: 'invalid_direction', error: 'direction must be long, short, or neutral' };
  }
  const timeframeOptions = parseScorecardOptions(['--tf', timeframes]);
  const rawTimeframes = timeframes.split(',');
  const requestedTimeframes = rawTimeframes
    .map((value) => value.trim())
    .filter(Boolean);
  if (!timeframeOptions.ok || timeframeOptions.tfConfigs.length !== requestedTimeframes.length) {
    return { ok: false, type: 'scorecard', error_code: 'invalid_timeframe', error: `invalid scorecard timeframe list: ${timeframes}` };
  }
  const minConfidence = clamp(finiteNumber(query.min_conf, 0.3), 0, 1);
  const top = clamp(parseLimit(query.top) || 50, 1, 100);
  const args = [
    ...(family ? ['--family', family] : []),
    ...(direction ? ['--direction', direction] : []),
    '--tf', timeframes,
    '--min-conf', String(minConfidence),
    '--top', String(top),
  ];
  const cacheKey = JSON.stringify({ family, direction, timeframes, minConfidence, top });
  return withScorecardCache(cacheKey, () => runScorecardWorker(args));
}

async function backendCombinedResearch(query: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return buildCachedCombinedResearch({
    assetId: stringOrFallback(query.asset_id, ''),
    decisionAt: stringOrFallback(query.decision_at, new Date().toISOString()),
    timeframes: stringOrFallback(query.tf, '1h,4h,1d'),
  });
}

export {
  DEFAULT_BACKTEST_REPORT,
  SIGNAL_REPORT_MAX_AGE_MS,
  directionFromReturn,
  confidenceFromCandidate,
  selectedCandidate,
  backtestSummary,
  resolveSignalRequest,
  regenerateSignalModelReport,
  signalReportFreshness,
  signalReason,
  projectSignalCandidate,
  projectSignalCandidates,
  buildSignalStatusResponse,
  signalStatus,
  backendScorecard,
  backendCombinedResearch,
};

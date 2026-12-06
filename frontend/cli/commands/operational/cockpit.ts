'use strict';

/**
 * INTERACTIVE CLI COCKPIT MODEL & RENDERER
 *
 * Extracted from `status.ts` to keep cockpit card aggregation, Polymarket
 * portfolio merging, terminal rendering, and `--inspect` lookup isolated from
 * `sv status` reporting while re-exporting from `status.ts` for backward compat.
 */

const { spawnSync } = require('node:child_process');
const { loadConfig, loadExternalQuoteInputs } = require('../../../../backend/scripts/data_ops/ingest_market_data.ts');
const { DEFAULT_PORTFOLIO } = require('../../../../backend/services/runtime/paths.ts');
const { validateSnapshot } = require('../../../../backend/research/contracts/analysis/validation.ts');
const { isRichTerminal } = require('../../../tui/index.ts');
const A = require('../../lib/ansi.ts');
const { buildTradeGatewayLaunch } = require('../../../../backend/services/runtime/backend_bridge.ts');
const { parseGatewayJsonOutput } = require('../trade/trade_polymarket.ts');
const { buildAggregatedPortfolioSnapshot } = require('../../../../backend/execution/src/polymarket/index.ts');
const { collectMarketHealthSummary } = require('./operational_diagnostics.ts');

const utils = require('../../lib/utils.ts');
const { pageText, hasFlag, printPayload, renderHumanValue, safeReadJson, labelState } = utils;
const { REPO_ROOT, DEFAULT_SNAPSHOT, DEFAULT_QUALITY_REPORT, DEFAULT_FEATURES, DEFAULT_MODEL_REPORT, DEFAULT_BACKTEST } = utils;

const { backendAvailability } = require('../tools/backend.ts');

function summarizeModelCard(report: Record<string, any> | null | undefined) {
  const winner = report && report.winner ? report.winner : null;
  const top = winner || (report && Array.isArray(report.models) && report.models[0]) || null;
  return {
    source: DEFAULT_MODEL_REPORT,
    last_checked: report && report.generated_at ? report.generated_at : null,
    state: top ? labelState(true, Boolean((top.oos_expected_value != null && top.oos_expected_value < 0) || (top.expected_value != null && top.expected_value < 0))) : 'warn',
    title: top ? top.name || top.model || 'model_candidate' : 'no_model_report',
    subtitle: top ? top.description || `trades=${top.trades || 0}` : 'model comparison cache missing',
    metrics: top ? {
      expected_value: top.expected_value ?? top.oos_expected_value ?? null,
      net_return: top.net_return ?? null,
      oos_expected_value: top.oos_expected_value ?? null,
      sharpe_like: top.sharpe_like ?? null,
    } : {},
    payload: report,
  };
}

function summarizeBacktestCard(report: Record<string, any> | null | undefined) {
  let backtestState = 'warn';
  if (report) {
    const negativeEv = Boolean(report.metrics && report.metrics.expected_value < 0);
    const isTrusted = report.trust_assessment?.grade <= 'C' && report.trust_assessment?.verdict !== 'do-not-trust-yet';
    const isSample = report.sample_mode === true;
    backtestState = (!isTrusted || isSample) ? 'warn' : labelState(true, negativeEv);
  }
  return {
    source: DEFAULT_BACKTEST,
    last_checked: report && report.generated_at ? report.generated_at : null,
    state: backtestState,
    title: report ? `${report.model || 'model'} / ${report.timeframe || 'all'}` : 'no_backtest_report',
    subtitle: report ? `trades=${report.metrics ? report.metrics.trades : 0}` : 'backtest cache missing',
    metrics: report ? {
      net_return: report.metrics ? report.metrics.net_return : null,
      max_drawdown: report.metrics ? report.metrics.max_drawdown : null,
      win_rate: report.metrics ? report.metrics.win_rate : null,
      expected_value: report.metrics ? report.metrics.expected_value : null,
      oos_expected_value: report.oos_expected_value ?? null,
    } : {},
    payload: report,
  };
}

function summarizeStatusCard(snapshot: Record<string, any> | null | undefined, quality: Record<string, any> | null | undefined) {
  const report = quality || {};
  const ok = Boolean(report.ok);
  const state = ok ? 'ok' : 'warn';
  const freshness = report.freshness || {};
  return {
    source: DEFAULT_SNAPSHOT,
    last_checked: snapshot && snapshot.fetched_at ? snapshot.fetched_at : null,
    state,
    title: snapshot && snapshot.mode ? snapshot.mode : 'unknown',
    subtitle: ok ? 'data cache healthy' : 'data cache needs attention',
    metrics: {
      usable_records: report.usable_records ?? 0,
      rejected_records: report.rejected_records ?? 0,
      stale_records: freshness.stale_records ?? 0,
      provider_errors: (report.provider_errors || []).length || 0,
    },
    payload: { snapshot, report },
  };
}

function summarizeFeaturesCard(features: Record<string, any> | null | undefined) {
  const featureFrame = features || {};
  const count = featureFrame.feature_count ?? (Array.isArray(featureFrame.features) ? featureFrame.features.length : 0);
  return {
    source: DEFAULT_FEATURES,
    last_checked: featureFrame.generated_at || null,
    state: count > 0 ? 'ok' : 'warn',
    title: `${count} feature rows`,
    subtitle: featureFrame.timeframe ? `timeframe=${featureFrame.timeframe}` : 'feature cache',
    metrics: {
      feature_count: count,
      symbols: Array.isArray(featureFrame.symbols) ? featureFrame.symbols.length : null,
    },
    payload: featureFrame,
  };
}

function summarizeOptionsCard() {
  let greeks = null;
  let smileRecords = [];
  try {
    const { getDefaultAnalyticsEngine } = require('../../../../backend/data/storage/sqlite_analytics.ts');
    const analytics = getDefaultAnalyticsEngine();
    greeks = analytics.getNetGreekExposure('BTC');
    smileRecords = analytics.getVolatilitySmile('BTC');
  } catch (_) {}

  const hasData = greeks && (greeks.contracts_count > 0 || greeks.total_open_interest > 0);
  const deribitConfigured = Boolean(process.env.DERIBIT_CLIENT_ID && process.env.DERIBIT_CLIENT_SECRET);
  const isTestnet = String(process.env.DERIBIT_TESTNET || 'true').toLowerCase() !== 'false';

  return {
    source: 'storage/data/relational/analytics.db',
    last_checked: new Date().toISOString(),
    state: hasData || deribitConfigured ? 'ok' : 'warn',
    title: `OPTIONS & DERIVATIVES [${isTestnet ? 'TESTNET' : 'LIVE'}]`,
    subtitle: deribitConfigured
      ? (hasData ? 'deribit gateway & analytics synced' : 'deribit configured, awaiting contracts')
      : 'zero-key options simulation & analytics active',
    metrics: {
      delta_oi: greeks ? Number((greeks.net_delta_oi || 0).toFixed(2)) : 0,
      gamma_oi: greeks ? Number((greeks.net_gamma_oi || 0).toFixed(2)) : 0,
      vega_oi: greeks ? Number((greeks.net_vega_oi || 0).toFixed(0)) : 0,
      theta_oi: greeks ? Number((greeks.net_theta_oi || 0).toFixed(0)) : 0,
      contracts: greeks ? greeks.contracts_count || 0 : 0,
      smile_points: smileRecords.length,
    },
    payload: { greeks, smile_count: smileRecords.length },
  };
}

// Cockpit Polymarket portfolio gateway fetcher.
// Spawns the gateway `polymarket portfolio --json` command with a 10s timeout and parses its JSON output, returning null on any failure.
// Without isolated error swallowing and timeout bounds, missing credentials or network stalls would crash or hang the cockpit render.
function fetchPolymarketPortfolioForCockpit() {
  try {
    const launch = buildTradeGatewayLaunch(['polymarket', 'portfolio', '--json']);
    const execPath = String(launch.command || process.execPath).trim();
    const r = spawnSync(execPath, launch.args, {
      cwd: REPO_ROOT, encoding: 'utf8', timeout: 10000, shell: false,
      env: launch.env,
    });
    return r.stdout ? parseGatewayJsonOutput(r.stdout, 'polymarket portfolio') : null;
  } catch {
    return null;
  }
}

// Polymarket equity merger for the cockpit portfolio card.
// Folds Polymarket collateral/equity into the base local portfolio snapshot via `buildAggregatedPortfolioSnapshot` and omits `equity` when neither source has a finite number.
// Without omitting empty equity, `Number(null) === 0` would be misread by `summarizePortfolioCard` as a valid zero-equity account instead of unavailable.
function mergePolymarketIntoPortfolio(portfolio: Record<string, any> | null | undefined, polymarket: unknown) {
  const base = portfolio && typeof portfolio === 'object' ? portfolio : {};
  const aggregated = buildAggregatedPortfolioSnapshot([], polymarket);
  const pmEntry = aggregated.brokers.find((b: { name?: string }) => b.name === 'Polymarket') || null;
  const baseEquity = Number.isFinite(Number(base.equity)) ? Number(base.equity) : null;
  const pmEquity = pmEntry && pmEntry.status === 'connected' ? aggregated.total_equity : 0;
  const merged: Record<string, unknown> = { ...base, polymarket: pmEntry };
  if (baseEquity != null || pmEquity) {
    merged.equity = (baseEquity || 0) + pmEquity;
  } else {
    delete merged.equity;
  }
  return merged;
}

function summarizePortfolioCard(portfolio: Record<string, any> | null | undefined) {
  const equity = portfolio && Number.isFinite(Number(portfolio.equity)) ? Number(portfolio.equity) : null;
  const exposure = portfolio && Number.isFinite(Number(portfolio.exposure)) ? Number(portfolio.exposure) : null;
  const credentialedPolymarketRead = Boolean(
    portfolio
    && portfolio.polymarket
    && portfolio.polymarket.status === 'connected',
  );
  return {
    source: DEFAULT_PORTFOLIO,
    last_checked: portfolio && portfolio.generated_at ? portfolio.generated_at : null,
    state: equity != null ? 'ok' : 'warn',
    title: equity != null ? `equity ${equity}` : 'portfolio unavailable',
    subtitle: credentialedPolymarketRead
      ? `credentialed Polymarket account read${exposure != null ? `; exposure=${exposure}` : ''}`
      : (exposure != null ? `exposure=${exposure}` : 'cached/local portfolio metrics only'),
    metrics: {
      equity,
      evidence_class: credentialedPolymarketRead ? 'credentialed_account_read' : 'cached_or_local',
      exposure,
      drawdown: portfolio ? portfolio.drawdown ?? null : null,
      readiness: portfolio ? portfolio.readiness ?? null : null,
    },
    payload: portfolio,
  };
}

// Deferred status snapshot loader accessor.
// Resolves `loadStatusSnapshot` from `./status.ts` at call time rather than module-evaluation time.
// Without deferred resolution, `status.ts` re-exporting `cockpit.ts` while `cockpit.ts` imports `status.ts` creates a circular CommonJS require returning undefined.
function resolveLoadStatusSnapshot(): () => { snapshot: Record<string, any> } {
  return (require('./status.ts') as { loadStatusSnapshot: () => { snapshot: Record<string, any> } }).loadStatusSnapshot;
}

function buildCockpitModel(
  opts: {
    includePolymarket?: boolean;
    quoteState?: string;
    loadStatusSnapshot?: () => { snapshot: Record<string, any> };
  } = {},
) {
  const loader = opts.loadStatusSnapshot || resolveLoadStatusSnapshot();
  const snapshot = loader().snapshot;
  const quality = safeReadJson(DEFAULT_QUALITY_REPORT);
  const features = safeReadJson(DEFAULT_FEATURES);
  const modelReport = safeReadJson(DEFAULT_MODEL_REPORT);
  const backtestReport = safeReadJson(DEFAULT_BACKTEST);
  const portfolio = safeReadJson(DEFAULT_PORTFOLIO);
  // Opt-in Polymarket network fetch gate.
  // Only spawns the Polymarket gateway when `opts.includePolymarket` is explicitly true (`commandCockpit`), keeping default calls strictly local file reads.
  // Without this gate, offline callers and unit tests invoking `buildCockpitModel()` would stall on external network I/O.
  const polymarket = opts.includePolymarket ? fetchPolymarketPortfolioForCockpit() : null;
  const statusCard = summarizeStatusCard(snapshot, quality);
  const modelCard = summarizeModelCard(modelReport);
  const backtestCard = summarizeBacktestCard(backtestReport);
  const featuresCard = summarizeFeaturesCard(features);
  const portfolioCard = summarizePortfolioCard(mergePolymarketIntoPortfolio(portfolio, polymarket));
  const optionsCard = summarizeOptionsCard();
  const cards = [
    statusCard,
    featuresCard,
    modelCard,
    backtestCard,
    portfolioCard,
    optionsCard,
  ];
  return {
    generated_at: new Date().toISOString(),
    time: new Date().toLocaleTimeString(),
    title: 'Sovereign CLI Cockpit',
    status: {
      backend: backendAvailability().available ? 'available' : 'unavailable',
      cache: statusCard.state,
      quote_provider: opts.quoteState !== undefined
        ? opts.quoteState
        : ((quality && (!quality.ok || (quality.provider_errors && quality.provider_errors.length > 0) || (quality.freshness && quality.freshness.stale_records > 0))) ? 'warn' : 'ok'),
    },
    cards,
  };
}

async function quoteProviderHeaderState() {
  try {
    const config = await loadConfig();
    const imported = await loadExternalQuoteInputs(config);
    const report = validateSnapshot({
      mode: 'live',
      fetched_at: new Date().toISOString(),
      sources: imported.records,
      errors: imported.errors,
    }, { rejectStale: true }).report;
    return imported.errors.length === 0 && report.ok ? 'ok' : 'warn';
  } catch {
    return 'warn';
  }
}

function renderCockpit(model: ReturnType<typeof buildCockpitModel>) {
  const dline = A.richGlyph('dline', isRichTerminal);
  const indicator = A.richGlyph('indicator', isRichTerminal);

  const lines = [];
  lines.push(`${A.c(A.SEMANTIC.HEADER, model.title)} ${A.muted('| ' + model.time)}`);
  lines.push(A.muted(dline.repeat(80)));

  const backendStatus = A.c(A.statusColor(model.status.backend), model.status.backend);
  const cacheStatus   = A.c(A.statusColor(model.status.cache),   model.status.cache);
  const quoteStatus   = A.c(A.statusColor(model.status.quote_provider), model.status.quote_provider);

  lines.push(`  ${A.c(A.BOLD, 'System:')} backend=${backendStatus}  cache=${cacheStatus}  quotes=${quoteStatus}`);
  lines.push(A.muted(A.GLYPH.hline.repeat(80)));

  for (const card of model.cards) {
    const dot = A.c(A.statusColor(card.state), indicator);
    lines.push(`  ${dot} ${A.c(A.BOLD, card.title.toUpperCase())} ${A.muted('(' + card.subtitle + ')')}`);

    const metrics = Object.entries(card.metrics || {}).filter(([, value]) => value != null);
    if (metrics.length) {
      const metricLine = metrics
        .map(([key, value]) => `${A.muted(key + '=')}${A.c(A.WHITE, String(renderHumanValue(value)).trim())}`)
        .join('  ');
      lines.push(`    ${metricLine}`);
    }
    lines.push('');
  }

  lines.push(A.muted(A.GLYPH.hline.repeat(80)));
  lines.push(`  ${A.c(A.BOLD, 'Commands:')} status | backend status | quotes status | models | bt | ${A.c(A.CYAN, 'trade balance')}`);
  lines.push(A.muted('  Tip: use --inspect <status|features|model|backtest|portfolio|options> for raw JSON.'));
  return lines.join('\n');
}

function cockpitInspectPayload(name: string) {
  const model = buildCockpitModel();
  const lookup: Record<string, unknown> = {
    status: model.cards[0],
    features: model.cards[1],
    model: model.cards[2],
    backtest: model.cards[3],
    portfolio: model.cards[4],
    options: model.cards[5],
  };
  return lookup[name] || null;
}

async function commandCockpit(args: string[]) {
  const quoteState = await quoteProviderHeaderState();
  const model = buildCockpitModel({ quoteState, includePolymarket: true });
  if (hasFlag(args, '--json')) {
    printPayload(model, args);
    return 0;
  }
  if (hasFlag(args, '--pager')) {
    pageText(renderCockpit(model), args);
  } else {
    console.log(renderCockpit(model));
  }
  return 0;
}

module.exports = {
  summarizeModelCard,
  summarizeBacktestCard,
  summarizeStatusCard,
  summarizeFeaturesCard,
  summarizeOptionsCard,
  summarizePortfolioCard,
  mergePolymarketIntoPortfolio,
  buildCockpitModel,
  quoteProviderHeaderState,
  renderCockpit,
  cockpitInspectPayload,
  commandCockpit,
  collectMarketHealthSummary,
};

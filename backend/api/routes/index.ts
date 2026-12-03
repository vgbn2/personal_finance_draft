import { createRequire } from 'node:module';
import health from './status/health.ts';
import auth from './account/auth.ts';
import sessionReauth from './account/session_reauth.ts';
import database from './account/database.ts';
import clusterRoutes from './system/cluster_routes.ts';
import publicMarketSummary from './public/public_market_summary.ts';
import publicFreshness from './public/public_freshness.ts';
import path from 'node:path';
import publicResearchSummary from './public/public_research_summary.ts';
import { REPO_ROOT } from '../../services/runtime/paths.ts';

const require = createRequire(path.join(REPO_ROOT, 'backend', 'api', 'routes', 'index.ts'));

export type ApiRouteHandler = {
  path?: string;
  handle: (query: Record<string, unknown>, context: Record<string, unknown>) => unknown | Promise<unknown>;
  status: (payload: unknown) => number;
};

const status = require('./status/status.ts') as ApiRouteHandler;
const clientStatus = require('./status/client_status.ts') as ApiRouteHandler;
const dataSummary = require('./data/data_summary.ts') as ApiRouteHandler;
const marketMonitor = require('./market/market_monitor.ts') as ApiRouteHandler;
const analytics = require('./market/analytics.ts') as ApiRouteHandler;
const backtest = require('./market/backtest.ts') as ApiRouteHandler;
const correlation = require('./market/correlation.ts') as ApiRouteHandler;
const stats = require('./market/stats.ts') as ApiRouteHandler;
const portfolio = require('./system/portfolio.ts') as ApiRouteHandler;
const universe = require('./data/universe.ts') as ApiRouteHandler;
const indicators = require('./data/indicators.ts') as ApiRouteHandler;
const quotes = require('./data/quotes.ts') as ApiRouteHandler;
const cacheList = require('./data/cache_list.ts') as ApiRouteHandler;
const signal = require('./market/signal.ts') as ApiRouteHandler;
const signalPromote = require('./market/signal_promote.ts') as ApiRouteHandler;
const system = require('./system/system.ts') as ApiRouteHandler;
const serviceHealth = require('./system/service_health.ts') as ApiRouteHandler;
const killSwitch = require('./system/kill_switch.ts') as ApiRouteHandler;
const strategies = require('./market/strategies.ts') as ApiRouteHandler;
const config = require('./account/config.ts') as ApiRouteHandler;
const sigmaBand = require('./market/sigma_band.ts') as ApiRouteHandler;
const bias = require('./market/bias.ts') as ApiRouteHandler;
const scorecard = require('./market/scorecard.ts') as ApiRouteHandler;
const combinedAnalysis = require('./market/combined_analysis.ts') as ApiRouteHandler;
const combinedPromote = require('./market/combined_promote.ts') as ApiRouteHandler;
const combinedPaperCycle = require('./market/combined_paper_cycle.ts') as ApiRouteHandler;
const engineRuntimeState = require('./bot/engine_runtime_state.ts') as ApiRouteHandler;
const runStatus = require('./status/run_status.ts') as ApiRouteHandler;
const orderExecutionCycle = require('./bot/order_execution_cycle.ts') as ApiRouteHandler;
const orderLiquidation = require('./bot/order_liquidation.ts') as ApiRouteHandler;
const infra = require('./system/infra.ts') as ApiRouteHandler;

const ROUTES: Record<string, ApiRouteHandler> = {
  '/health': health as unknown as ApiRouteHandler,
  '/api/status': status,
  '/api/client/status': clientStatus,
  '/api/data/summary': dataSummary,
  '/api/market/monitor': marketMonitor,
  '/api/analytics': analytics,
  '/api/auth/status': auth as unknown as ApiRouteHandler,
  '/api/auth/session/reauth': sessionReauth as unknown as ApiRouteHandler,
  '/api/backtest': backtest,
  '/api/correlation': correlation,
  '/api/database/status': database as unknown as ApiRouteHandler,
  '/api/backend/stats': stats,
  '/api/backend/portfolio': portfolio,
  '/api/universe': universe,
  '/api/cache/universe': universe,
  '/api/indicators': indicators,
  '/api/quotes/status': quotes,
  '/api/cache/list': cacheList,
  '/api/signal': signal,
  '/api/signal/promote': signalPromote,
  '/api/system/status': system,
  '/api/system/service-health': serviceHealth,
  '/api/kill-switch': killSwitch,
  '/api/strategies': strategies,
  '/api/config': config,
  '/api/sigma-band': sigmaBand,
  '/api/bias': bias,
  '/api/scorecard': scorecard,
  '/api/combined-analysis': combinedAnalysis,
  '/api/combined-analysis/promote': combinedPromote,
  '/api/combined-analysis/paper-cycle': combinedPaperCycle,
  '/api/bot/status': engineRuntimeState,
  '/api/engine/runtime-state': engineRuntimeState,
  '/api/run/status': runStatus,
  '/api/bot/cycle': orderExecutionCycle,
  '/api/order/execution-cycle': orderExecutionCycle,
  '/api/bot/sell': orderLiquidation,
  '/api/order/liquidation': orderLiquidation,
  '/api/system/infra': infra,
  '/api/cluster/status': clusterRoutes as unknown as ApiRouteHandler,
  '/api/public/market-summary': publicMarketSummary as unknown as ApiRouteHandler,
  '/api/public/freshness': publicFreshness as unknown as ApiRouteHandler,
  '/api/public/research-summary': publicResearchSummary as unknown as ApiRouteHandler,
};

export default ROUTES;

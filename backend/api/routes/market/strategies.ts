import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const path = require('node:path') as typeof import('node:path');

interface StrategyInfo {
  name?: string;
  kind?: string;
  family?: string;
  lane?: string;
  role?: string;
  grade?: string;
  score?: unknown;
  verdict?: string;
  last_backtest_at?: string;
  status?: string;
  enabled?: boolean;
  model?: string;
  universe?: unknown[];
  timeframe?: string;
  risk?: { signal_threshold?: unknown };
  ok?: boolean;
}

interface StrategyModule {
  readStrategyRegistry: () => string[];
  inspectStrategyFile: (filePath: string) => StrategyInfo;
}

let _strategyModule: StrategyModule | null = null;
function getStrategyModule(): StrategyModule | null {
  if (!_strategyModule) {
    try {
      _strategyModule = require('../../../../frontend/cli/commands/strategies/index.ts') as StrategyModule;
    } catch {
      _strategyModule = null;
    }
  }
  return _strategyModule;
}

const __routeExport = {
  path: '/api/strategies',
  status: (payload: { ok?: boolean } | null | undefined): number => (payload && payload.ok !== false ? 200 : 503),
  handle: (): Record<string, unknown> => {
    const mod = getStrategyModule();
    if (!mod) {
      return { ok: false, type: 'strategy_catalog', error: 'strategy module unavailable', strategies: [] };
    }
    try {
      const files = mod.readStrategyRegistry();
      const strategies: Record<string, unknown>[] = files.map((filePath) => {
        const info = mod.inspectStrategyFile(filePath);
        return {
          name: info.name || path.basename(filePath, '.yaml'),
          path: filePath,
          kind: info.kind || null,
          family: info.family || info.kind || null,
          lane: info.lane || 'single_asset',
          role: info.role || 'strategy',
          grade: info.grade || null,
          score: Number.isFinite(Number(info.score)) ? Number(info.score) : null,
          verdict: info.verdict || null,
          last_backtest_at: info.last_backtest_at || null,
          status: info.status || null,
          enabled: info.enabled !== false,
          model: info.model || null,
          universe: info.universe || [],
          timeframe: info.timeframe || null,
          signal_threshold: info.risk?.signal_threshold ?? null,
          ok: info.ok !== false,
          surface: 'research',
          execution: info.enabled === true,
        };
      });
      strategies.push({
        name: 'options_trading',
        path: null,
        kind: 'options',
        family: 'options',
        lane: 'cross_asset',
        role: 'research_signal',
        grade: null,
        score: null,
        verdict: null,
        last_backtest_at: null,
        status: 'research_only',
        enabled: false,
        model: null,
        universe: [],
        timeframe: null,
        signal_threshold: null,
        ok: true,
        surface: 'research',
        execution: false,
        note: 'Options signal research is cataloged, but no option-chain execution wired.',
      });
      return {
        ok: true,
        type: 'strategy_catalog',
        count: strategies.length,
        strategies,
      };
    } catch (err) {
      return { ok: false, type: 'strategy_catalog', error: err instanceof Error ? err.message : String(err), strategies: [] };
    }
  },
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;

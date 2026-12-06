import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const {
  REPO_ROOT,
  BACKEND_CANDIDATES,
  CLI_CANDIDATES,
  DEFAULT_SNAPSHOT,
  DEFAULT_QUALITY_REPORT,
  DEFAULT_MODEL_REPORT,
  DEFAULT_BACKTEST,
} = require('../../services/runtime/paths.ts') as {
  REPO_ROOT: string;
  BACKEND_CANDIDATES: string[];
  CLI_CANDIDATES: string[];
  DEFAULT_SNAPSHOT: string;
  DEFAULT_QUALITY_REPORT: string;
  DEFAULT_MODEL_REPORT: string;
  DEFAULT_BACKTEST: string;
};
const { resolveRuntimePolicy } = require('../../services/runtime/runtime_policy.ts') as {
  resolveRuntimePolicy: (options?: Record<string, unknown>) => unknown;
};

const {
  withCache,
  locateBackendBinary,
  locateNodeCli,
  runBackend,
  runNodeCli,
} = require('./cli_executor_cache.ts') as {
  withCache: <T extends Record<string, unknown>>(rawKey: unknown, producer: () => T) => T;
  locateBackendBinary: () => string | null;
  locateNodeCli: () => string | null;
  runBackend: (commandArgs: string[]) => Record<string, unknown>;
  runNodeCli: (commandArgs: string[]) => Record<string, unknown>;
};

const {
  DEFAULT_HISTORY,
  stringOrFallback,
  localStatsFromEquityCsv,
  hasUsefulCorrelationPayload,
  buildCorrelationMatrix,
  localBackendFallback,
} = require('./cli_executor_market.ts') as {
  DEFAULT_HISTORY: string;
  stringOrFallback: ((value: unknown, fallback: string) => string) & ((value: unknown, fallback: null) => string | null);
  localStatsFromEquityCsv: (equityCsv: unknown) => Record<string, unknown>;
  hasUsefulCorrelationPayload: (payload: Record<string, unknown> | null | undefined) => boolean;
  buildCorrelationMatrix: (query?: Record<string, unknown>) => Record<string, unknown>;
  localBackendFallback: (command: string, query?: Record<string, unknown>) => Record<string, unknown>;
};

const {
  isValidPositionId,
  isValidTimeframe,
  sanitizeSymbol,
  isPathWithinAllowedRoots,
} = require('./input_validator.ts') as {
  isValidPositionId: (id: string) => boolean;
  isValidTimeframe: (tf: string) => boolean;
  sanitizeSymbol: (symbol: string) => string | null;
  isPathWithinAllowedRoots: (candidate: string) => boolean;
};

const {
  DEFAULT_BACKTEST_REPORT,
  SIGNAL_REPORT_MAX_AGE_MS,
  backtestSummary,
  signalStatus,
  backendScorecard,
  backendCombinedResearch,
} = require('./cli_executor_signals.ts') as {
  DEFAULT_BACKTEST_REPORT: string;
  SIGNAL_REPORT_MAX_AGE_MS: number;
  backtestSummary: (backtest?: Record<string, unknown> | null) => Record<string, unknown>;
  signalStatus: (query?: Record<string, unknown>, runtime?: { now?: number; reportMaxAgeMs?: number }) => Record<string, unknown>;
  backendScorecard: (query?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  backendCombinedResearch: (query?: Record<string, unknown>) => Promise<Record<string, unknown>>;
};

function backendStatus(query: Record<string, unknown> = {}): Record<string, unknown> {
  if (query.input) {
    const candidate = path.resolve(REPO_ROOT, String(query.input));
    if (!isPathWithinAllowedRoots(candidate)) {
      return { ok: false, error: 'Path traversal denied: input outside allowed roots' };
    }
  }
  if (query.quality_report) {
    const candidate = path.resolve(REPO_ROOT, String(query.quality_report));
    if (!isPathWithinAllowedRoots(candidate)) {
      return { ok: false, error: 'Path traversal denied: quality_report outside allowed roots' };
    }
  }
  const input = stringOrFallback(query.input, DEFAULT_SNAPSHOT);
  const qualityReport = stringOrFallback(query.quality_report, DEFAULT_QUALITY_REPORT);
  // What is it? Cache key including both snapshot input and quality report path.
  // What does it do? Prevents distinct quality_report queries from colliding on the same status cache entry.
  // Why is it needed? Without qualityReport in the key, callers querying a different quality report receive stale cached status.
  return withCache(`status:${input}:${qualityReport}`, () => {
    const args = [
      'status',
      '--snapshot',
      input,
      '--quality',
      stringOrFallback(query.quality_report, DEFAULT_QUALITY_REPORT),
      '--json',
    ];
    const backend = runBackend(args);
    return backend.available ? backend : runNodeCli(args);
  });
}

function backendDataSummary(query: Record<string, unknown> = {}): Record<string, unknown> {
  const rawSymbol = stringOrFallback(query.symbol, 'SPY');
  const symbol = sanitizeSymbol(rawSymbol) || 'SPY';
  const rawTimeframe = stringOrFallback(query.timeframe, '1d');
  const timeframe = isValidTimeframe(rawTimeframe) ? rawTimeframe : '1d';
  const maxBars = stringOrFallback(query.max_bars, '0');
  const explicitInput = typeof query.input === 'string' && query.input.trim()
    ? query.input.trim()
    : null;
  if (explicitInput) {
    const candidate = path.resolve(REPO_ROOT, explicitInput);
    if (!isPathWithinAllowedRoots(candidate)) {
      return { ok: false, error: 'Path traversal denied: input outside allowed roots' };
    }
  }
  if (!explicitInput) {
    return withCache(`summary:canonical:${symbol}:${timeframe}:${maxBars}`, () => runNodeCli([
      'backend',
      'data',
      'summary',
      '--symbol',
      symbol,
      '--timeframe',
      timeframe,
      '--max-bars',
      maxBars,
      '--json',
    ]));
  }

  const input = explicitInput;
  return withCache(`summary:${symbol}:${timeframe}:${input}:${maxBars}`, () => {
    const args = [
      'data',
      'summary',
      '--symbol',
      symbol,
      '--timeframe',
      timeframe,
      '--input',
      input,
      '--max-bars',
      maxBars,
      '--json',
    ];
    const backend = runBackend(args);
    if (backend.available) {
      return backend;
    }
    const nodeCli = runNodeCli(['backend', ...args]);
    if (nodeCli.ok) {
      return nodeCli;
    }
    return localBackendFallback('data summary', query);
  });
}

function backendCorrelation(query: Record<string, unknown> = {}): Record<string, unknown> {
  if (query.input) {
    const candidate = path.resolve(REPO_ROOT, String(query.input));
    if (!isPathWithinAllowedRoots(candidate)) {
      return { ok: false, error: 'Path traversal denied: input outside allowed roots' };
    }
  }
  const symbols = stringOrFallback(query.symbols, 'AAPL,MSFT,SPY');
  const rawTimeframe = stringOrFallback(query.timeframe, '1d');
  const timeframe = isValidTimeframe(rawTimeframe) ? rawTimeframe : '1d';
  const input = stringOrFallback(query.input, DEFAULT_HISTORY);
  const maxBars = stringOrFallback(query.max_bars, '252');
  return withCache(`correlation:${symbols}:${timeframe}:${input}:${maxBars}`, () => {
    const args = [
      'correlation',
      '--symbols',
      symbols,
      '--timeframe',
      timeframe,
      '--input',
      input,
      '--max-bars',
      maxBars,
      '--json',
    ];
    const backend = runBackend(args);
    if (hasUsefulCorrelationPayload(backend)) {
      return backend;
    }
    const nodeCli = runNodeCli(['backend', ...args]);
    if (hasUsefulCorrelationPayload(nodeCli)) {
      return nodeCli;
    }
    return localBackendFallback('correlation', query);
  });
}

function backendStats(query: Record<string, unknown> = {}): Record<string, unknown> {
  // What is it? Pre-cache path containment guard for explicit stats input files.
  // What does it do? Validates query.input against allowed roots before consulting the in-memory response cache.
  // Why is it needed? Checking path traversal inside withCache lets a valid cached entry mask or bypass validation on later requests.
  let validatedInputPath: string | null = null;
  if (!stringOrFallback(query.equity, null) && query.input) {
    const candidate = path.resolve(REPO_ROOT, String(query.input));
    if (!isPathWithinAllowedRoots(candidate)) {
      return {
        available: Boolean(locateBackendBinary()),
        ok: false,
        type: 'backend_stats',
        engine: 'sovereign_web_api',
        schema_version: 1,
        error: 'Path traversal denied: path outside repository root',
      };
    }
    validatedInputPath = candidate;
  }
  return withCache(`stats:${String(query.equity || 'latest')}:${String(validatedInputPath || 'default')}`, () => {
    let equityCsv = stringOrFallback(query.equity, null);
    let equitySource: string | null = equityCsv ? 'query' : null;
    if (!equityCsv) {
      const inputPath = validatedInputPath || DEFAULT_BACKTEST_REPORT;
      try {
        const backtest = JSON.parse(fs.readFileSync(inputPath, 'utf8')) as {
          equity_curve?: Array<{ equity: number }>;
        } | null;
        if (backtest && backtest.equity_curve && Array.isArray(backtest.equity_curve)) {
          equityCsv = backtest.equity_curve.map((point) => (point.equity * 100).toFixed(2)).join(',');
          equitySource = inputPath;
        }
      } catch {
        // Ignored
      }
    }
    if (!equityCsv) {
      return {
        available: Boolean(locateBackendBinary()),
        ok: false,
        type: 'backend_stats',
        engine: 'sovereign_web_api',
        schema_version: 1,
        error: 'No equity curve found. Run a backtest first or pass equity explicitly.',
      };
    }

    const args = [
      'stats',
      '--equity',
      equityCsv,
      '--json',
    ];
    const nodeArgs = [
      'backend',
      'stats',
      '--equity',
      equityCsv,
      '--json',
    ];
    const backend = runBackend(args);
    const payload = backend.available ? backend : runNodeCli(nodeArgs);
    if (payload.ok === false) {
      return {
        ...localStatsFromEquityCsv(equityCsv),
        equity_source: equitySource,
        fallback_reason: payload.error || 'backend_stats_unavailable',
      };
    }
    return {
      ...payload,
      equity_source: equitySource,
    };
  });
}

function backendUniverse(query: Record<string, unknown> = {}): Record<string, unknown> {
  if (query.input) {
    const candidate = path.resolve(REPO_ROOT, String(query.input));
    if (!isPathWithinAllowedRoots(candidate)) {
      return { ok: false, error: 'Path traversal denied: input outside allowed roots' };
    }
  }
  const input = stringOrFallback(query.input, DEFAULT_HISTORY);
  const maxEntries = stringOrFallback(query.max_entries, '0');
  return withCache(`universe:${input}:${maxEntries}`, () => {
    const args = [
      'universe',
      '--input',
      input,
      '--max-entries',
      maxEntries,
      '--json',
    ];
    const backend = runBackend(args);
    if (backend.available) {
      return backend;
    }
    const nodeCli = runNodeCli(args);
    if (nodeCli.ok) {
      return nodeCli;
    }
    return localBackendFallback('universe', query);
  });
}

function backendPortfolio(query: Record<string, unknown> = {}): Record<string, unknown> {
  // What is it? Query-scoped portfolio cache key.
  // What does it do? Includes cash and positions query overrides in the cache key for local fixture fallback.
  // Why is it needed? Without query parameters in the key, sequential fixture requests return the first request's cached snapshot.
  return withCache(`portfolio:aggregated:${String(query.cash || '')}:${String(query.positions || '')}`, () => {
    const args = [
      'trade',
      'aggregate_portfolio',
      '--json',
    ];
    const payload = runNodeCli(args);

    if (payload.ok === false) {
      return {
        ...localBackendFallback('portfolio', query),
        fallback_reason: payload.error || 'aggregate_portfolio_unavailable',
      };
    }

    const liveBucket = ((payload && payload.live) || {}) as Record<string, unknown>;
    const livePaperBucket = ((payload && payload.live_paper) || {}) as Record<string, unknown>;
    const paperBucket = (payload && payload.paper ? payload.paper : null) as Record<string, unknown> | null;
    const hasNestedBuckets = Boolean(payload && (payload.live || payload.live_paper || payload.paper));
    const rawPositions = (Array.isArray(payload.positions)
      ? payload.positions
      : [
          ...(Array.isArray(liveBucket.positions) ? liveBucket.positions : []),
          ...(Array.isArray(livePaperBucket.positions) ? livePaperBucket.positions : []),
          ...(paperBucket && Array.isArray(paperBucket.positions) ? paperBucket.positions : []),
        ]) as Record<string, unknown>[];
    const cash = hasNestedBuckets
      ? Number(liveBucket.total_usd || 0)
        + Number(livePaperBucket.total_usd || 0)
        + (paperBucket ? Number(paperBucket.virtual_balance || 0) : 0)
      : Number(payload.total_usd || 0);
    const totalEquity = hasNestedBuckets
      ? Number(liveBucket.total_equity || 0)
        + Number(livePaperBucket.total_equity || 0)
        + (paperBucket ? Number(paperBucket.equity_marked_at_cost || 0) : 0)
      : Number(payload.total_equity || 0);
    const brokers = Array.isArray(payload.brokers)
      ? payload.brokers
      : [
          ...(Array.isArray(liveBucket.brokers) ? liveBucket.brokers : []),
          ...(Array.isArray(livePaperBucket.brokers) ? livePaperBucket.brokers : []),
        ];

    return {
      available: true,
      ok: true,
      type: 'portfolio_snapshot',
      engine: 'sovereign_gateway',
      schema_version: 1,
      source: 'multi_broker_aggregation',
      cash,
      positions: rawPositions.map((p) => ({
        symbol: p.symbol || p.token_id || p.market_id,
        quantity: p.quantity !== undefined ? p.quantity : p.shares,
        average_price: p.averagePrice !== undefined ? p.averagePrice : p.avg_price,
        market_value: p.marketValue !== undefined ? p.marketValue : p.cost_basis,
        unrealized_pl: p.unrealizedPl !== undefined ? p.unrealizedPl : 0,
      })),
      summary: {
        market_value: totalEquity - cash,
        equity: totalEquity,
        positions: rawPositions.length,
      },
      brokers,
      ...(hasNestedBuckets ? { live: liveBucket, live_paper: livePaperBucket, paper: paperBucket } : {}),
    };
  });
}

function backendIndicators(query: Record<string, unknown> = {}): Record<string, unknown> {
  const rawSymbol = stringOrFallback(query.symbol, '');
  const symbol = rawSymbol ? (sanitizeSymbol(rawSymbol) || '') : '';
  const rawTimeframe = stringOrFallback(query.timeframe, '1d');
  const timeframe = isValidTimeframe(rawTimeframe) ? rawTimeframe : '1d';
  return withCache(`indicators:${symbol}:${timeframe}`, () => {
    const args = [
      'indicators',
      '--symbol',
      symbol,
      '--timeframe',
      timeframe,
      '--json',
    ];
    const nodeCli = runNodeCli(args);
    if (nodeCli.exit_code === 0 && nodeCli.ok !== false && !nodeCli.error) {
      return {
        ...nodeCli,
        ok: true,
      };
    }
    return {
      ...nodeCli,
      available: true,
      ok: false,
      error: nodeCli.error || 'indicators_command_failed',
    };
  });
}

function backendKillSwitch(subcommand = 'status'): Record<string, unknown> {
  const args = ['kill-switch', subcommand];
  const backend = runBackend(args);
  if (backend.available) {
    return backend;
  }
  return { ok: false, error: 'Kill switch only available via C++ backend' };
}

function backendCacheList(): Record<string, unknown> {
  const cacheDir = path.join(REPO_ROOT, 'storage', 'data', 'cache');
  try {
    if (!fs.existsSync(cacheDir)) {
      return { ok: true, files: [] };
    }
    const files = fs.readdirSync(cacheDir)
      .filter((file) => file.endsWith('.json'))
      .map((file) => {
        const fullPath = path.join(cacheDir, file);
        const stats = fs.statSync(fullPath);
        return {
          name: file,
          size: stats.size,
          mtime: stats.mtime,
        };
      });
    return { ok: true, files };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function quoteSources(): Record<string, unknown> {
  return withCache('quote_sources', () => runNodeCli(['quotes', 'status', '--json']));
}

function cliStatus(): Record<string, unknown> {
  return withCache('cli_status', () => runNodeCli(['status', '--json']));
}

function systemStatus(): Record<string, unknown> {
  return withCache('system_status', () => {
    const cli = cliStatus();
    const backend = backendStatus();
    const quotes = quoteSources();
    const cache = backendCacheList();
    const components = {
      cli: {
        ok: cli.ok !== false && cli.exit_code === 0,
        phase: cli.phase || null,
        cache_mode: cli.cache_mode || null,
        records: cli.records || 0,
        usable_records: cli.usable_records || 0,
        stale_records: cli.stale_records || 0,
        provider_errors: cli.provider_errors || 0,
        cli_path: cli.cli_path || null,
      },
      backend: {
        ok: backend.available !== false && backend.ok !== false,
        available: backend.available !== false,
        type: backend.type || null,
      },
      quotes: {
        ok: Boolean(quotes.ok),
        enabled: quotes.enabled !== false,
        records: quotes.records || 0,
        stale_records: quotes.stale_records || 0,
        providers: Array.isArray(quotes.providers)
          ? (quotes.providers as Record<string, unknown>[]).map((provider) => ({
              provider: provider.provider,
              status: provider.status,
              configured: Boolean(provider.configured),
              records: provider.records || 0,
              stale_records: provider.stale_records || 0,
            }))
          : [],
      },
      cache: {
        ok: Boolean(cache.ok),
        files: Array.isArray(cache.files) ? cache.files.length : 0,
      },
    };

    return {
      ok: components.cli.ok && components.backend.ok,
      type: 'system_status',
      schema_version: 1,
      degraded: !components.quotes.ok || !components.cache.ok,
      runtime_policy: cli.runtime_policy || resolveRuntimePolicy(),
      components,
    };
  });
}

function botStatus(_query: Record<string, unknown> = {}): Record<string, unknown> {
  return runNodeCli(['bot', 'status', '--json']);
}

function botCycle(query: Record<string, unknown> = {}): Record<string, unknown> {
  const extraArgs: string[] = [];
  if (query.live === 'true') extraArgs.push('--live');
  return runNodeCli(['bot', 'cycle', '--json', ...extraArgs]);
}

function botSell(query: Record<string, unknown> = {}): Record<string, unknown> {
  const positionId = String(query.position_id || '');
  if (!positionId) return { ok: false, error: 'position_id required' };
  if (!isValidPositionId(positionId)) return { ok: false, error: 'invalid_position_id' };
  return runNodeCli(['bot', 'sell', '--position-id', positionId, '--json']);
}

export {
  BACKEND_CANDIDATES,
  CLI_CANDIDATES,
  DEFAULT_BACKTEST_REPORT,
  DEFAULT_HISTORY,
  DEFAULT_MODEL_REPORT,
  DEFAULT_QUALITY_REPORT,
  DEFAULT_SNAPSHOT,
  backendCacheList,
  backendCorrelation,
  backendCombinedResearch,
  backendDataSummary,
  backendPortfolio,
  backendScorecard,
  SIGNAL_REPORT_MAX_AGE_MS,
  backendUniverse,
  buildCorrelationMatrix,
  backendIndicators,
  backendStats,
  backtestSummary,
  backendStatus,
  backendKillSwitch,
  cliStatus,
  locateBackendBinary,
  locateNodeCli,
  localStatsFromEquityCsv,
  quoteSources,
  runBackend,
  runNodeCli,
  signalStatus,
  systemStatus,
  botStatus,
  botCycle,
  botSell,
};

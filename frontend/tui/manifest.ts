'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

export interface SymbolOption {
  label: string;
  value: string;
  category: string;
}

export interface SelectOptionItem {
  label: string;
  value: string;
}

export type ManifestSelectOption = string | SelectOptionItem | SymbolOption;

export interface UniverseCache {
  symbols: SymbolOption[];
  timeframes: string[];
}

export interface ManifestFlagSpec {
  type: 'confirm' | 'select' | 'text';
  label: string;
  default?: string | boolean;
  options?: ManifestSelectOption[] | (() => ManifestSelectOption[]);
}

export interface ManifestCommandSpec {
  id: string;
  label: string;
  prefix?: string[];
  args?: string[];
  loading?: boolean;
  flags?: Record<string, ManifestFlagSpec>;
}

export interface ManifestCategorySpec {
  id: string;
  label: string;
}

interface UserSettingsModule {
  VALID_FLAGS: ReadonlyArray<string>;
}

interface StrategyModule {
  registeredStrategyOptions: () => SelectOptionItem[];
}

interface BacktestHistorySource {
  symbol?: string;
  family?: string;
  timeframe?: string;
}

interface BacktestHistoryData {
  sources?: BacktestHistorySource[];
}

const { VALID_FLAGS } = require('../../backend/services/runtime/user_settings.ts') as UserSettingsModule;

const CACHE_TTL_MS = 5000;
let _walletCache: string | null = null;
let _walletCacheTime = 0;
let _assetMappingCache: Record<string, string[]> | null = null;
let _assetMappingCacheTime = 0;
let _universeCache: UniverseCache | null = null;
let _universeCacheTime = 0;
let _strategiesCache: SelectOptionItem[] | null = null;
let _strategiesCacheTime = 0;

function getPmWalletAddress(): string | null {
  const now = Date.now();
  if (_walletCache !== null && (now - _walletCacheTime) < CACHE_TTL_MS) {
    return _walletCache;
  }
  try {
    const envPath = path.resolve(__dirname, '../../.env');
    if (fs.existsSync(envPath)) {
      const raw = fs.readFileSync(envPath, 'utf8');
      const match = raw.match(/^POLYMARKET_WALLET_ADDRESS\s*=\s*(.+)$/m);
      if (match && match[1]) {
        const addr = match[1].trim();
        _walletCache = addr.slice(0, 8) + '…' + addr.slice(-4);
        _walletCacheTime = now;
        return _walletCache;
      }
    }
  } catch {
    // ignore missing or unreadable .env
  }
  _walletCache = null;
  _walletCacheTime = now;
  return null;
}

const TIMEZONE_OPTIONS: SelectOptionItem[] = [
  { label: '(UTC+0)   UTC',                   value: 'UTC' },
  { label: '(UTC+0)   Europe/London',          value: 'Europe/London' },
  { label: '(UTC+1)   Europe/Berlin',          value: 'Europe/Berlin' },
  { label: '(UTC+7)   Asia/Ho_Chi_Minh',       value: 'Asia/Ho_Chi_Minh' },
  { label: '(UTC+8)   Asia/Singapore',         value: 'Asia/Singapore' },
  { label: '(UTC+9)   Asia/Tokyo',             value: 'Asia/Tokyo' },
  { label: '(UTC+10)  Australia/Sydney',       value: 'Australia/Sydney' },
  { label: '(UTC−5)   America/New_York',       value: 'America/New_York' },
  { label: '(UTC−6)   America/Chicago',        value: 'America/Chicago' },
  { label: '(UTC−8)   America/Los_Angeles',    value: 'America/Los_Angeles' },
];

function getAssetMapping(): Record<string, string[]> {
  const now = Date.now();
  if (_assetMappingCache !== null && (now - _assetMappingCacheTime) < CACHE_TTL_MS) {
    return _assetMappingCache;
  }
  try {
    const assetMappingPath = path.join(__dirname, '../../configs/asset_mapping.json');
    if (fs.existsSync(assetMappingPath)) {
      const parsed = JSON.parse(fs.readFileSync(assetMappingPath, 'utf8')) as { mapping?: Record<string, string[]> };
      _assetMappingCache = parsed.mapping || {};
      _assetMappingCacheTime = now;
      return _assetMappingCache;
    }
  } catch {
    // ignore malformed asset mapping
  }
  _assetMappingCache = {};
  _assetMappingCacheTime = now;
  return {};
}

function getCategoryForSymbol(symbol: string): string {
  const mapping = getAssetMapping();
  for (const [category, symbols] of Object.entries(mapping)) {
    if (Array.isArray(symbols) && symbols.some((s) => symbol.includes(s))) {
      return category;
    }
  }
  return 'Equities';
}

function getCachedUniverse(): UniverseCache {
  const now = Date.now();
  if (_universeCache !== null && (now - _universeCacheTime) < CACHE_TTL_MS) {
    return _universeCache;
  }
  const cachePath = path.join(__dirname, '../../storage/data/cache/backtest_history.json');

  const configSymbols: SymbolOption[] = [];
  try {
    const configPath = [
      path.join(__dirname, '../../configs/data_sources.yaml'),
      path.join(__dirname, '../../configs/markets/data_sources.yaml'),
    ].find((candidate) => fs.existsSync(candidate));
    if (configPath) {
      const content = fs.readFileSync(configPath, 'utf8');
      const sections = ['equities', 'indices', 'commodities', 'fx', 'crypto'];
      for (const s of sections) {
        const match = content.match(new RegExp(`${s}:[\\s\\S]+?symbols:\\s*\\[(.*?)\\]`));
        if (match && match[1]) {
          const symbols = match[1].split(',').map((sym) => sym.trim().replace(/"/g, '').replace(/'/g, ''));
          for (const sym of symbols) {
            if (sym) configSymbols.push({ label: sym, value: sym, category: s.charAt(0).toUpperCase() + s.slice(1) });
          }
        }
      }
    }
  } catch {
    // ignore config read error
  }

  if (!fs.existsSync(cachePath)) {
    _universeCache = {
      symbols: configSymbols.length > 0 ? configSymbols : [{ label: 'AAPL', value: 'AAPL', category: 'Equities' }],
      timeframes: ['1mo', '1wk', '1d', '1h', '5m', '1m'],
    };
    _universeCacheTime = now;
    return _universeCache;
  }

  try {
    const data = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as BacktestHistoryData;
    const symbolsMap = new Map<string, SymbolOption>();
    const tfs = new Set<string>();
    (data.sources || []).forEach((s) => {
      if (s.symbol) {
        const category = s.family ? s.family.charAt(0).toUpperCase() + s.family.slice(1) : getCategoryForSymbol(s.symbol);
        symbolsMap.set(s.symbol, { label: s.symbol, value: s.symbol, category });
      }
      if (s.timeframe) tfs.add(s.timeframe);
    });

    const groupedSymbols = Array.from(symbolsMap.values()).sort((a, b) => {
      if (a.category < b.category) return -1;
      if (a.category > b.category) return 1;
      return a.label.localeCompare(b.label);
    });

    _universeCache = {
      symbols: groupedSymbols,
      timeframes: Array.from(tfs).sort(),
    };
    _universeCacheTime = now;
    return _universeCache;
  } catch {
    _universeCache = {
      symbols: [
        { label: 'AAPL', value: 'AAPL', category: 'Equities' },
        { label: 'BTCUSDT', value: 'BTCUSDT', category: 'Crypto' },
      ],
      timeframes: ['1d'],
    };
    _universeCacheTime = now;
    return _universeCache;
  }
}

function getCachedSymbols(): SymbolOption[] {
  return getCachedUniverse().symbols;
}

function getCachedTimeframes(): string[] {
  return getCachedUniverse().timeframes;
}

function getRegisteredStrategies(): SelectOptionItem[] {
  const now = Date.now();
  if (_strategiesCache !== null && (now - _strategiesCacheTime) < CACHE_TTL_MS) {
    return _strategiesCache;
  }
  try {
    const { registeredStrategyOptions } = require('../cli/commands/strategies/strategy.ts') as StrategyModule;
    _strategiesCache = registeredStrategyOptions();
    _strategiesCacheTime = now;
    return _strategiesCache;
  } catch {
    _strategiesCache = [{ label: 'Mean Reversion', value: 'configs/strategies/curated/mean_reversion.yaml' }];
    _strategiesCacheTime = now;
    return _strategiesCache;
  }
}

const COMMAND_MANIFEST: {
  categories: ManifestCategorySpec[];
  commands: Record<string, ManifestCommandSpec[]>;
} = {
  categories: [
    { id: 'op',         label: 'Operational Dashboard & Health' },
    { id: 'data',       label: 'Data & Backfill' },
    { id: 'backend',    label: 'Tools' },
    { id: 'research',   label: 'Research & Backtesting' },
    { id: 'ai',         label: 'AI & Machine Learning' },
    { id: 'trade',      label: 'Execution & Trading' },
    { id: 'polymarket', label: 'Prediction Markets' },
    { id: 'settings',   label: 'Settings & Preferences' },
    { id: 'account',    label: 'Account & Auth' },
  ],
  commands: {
    op: [
      { id: 'status',   label: 'Status ', args: [] },
      { id: 'cockpit',  label: 'Terminal dashboard', args: [] },
      { id: 'watch',    label: 'Watch', args: [] },
    ],
    data: [
      { id: 'integrity',   prefix: ['backend'], label: 'Integrity', args: [], flags: {
        '--audit-vintages': { type: 'confirm', label: 'Only show vintage anomalies?', default: false },
      } },
      { id: 'ingest',      label: 'Ingest ', loading: true, flags: {
        '--family': { type: 'select', options: [
          'all', 'crypto', 'fx', 'equities', 'indices', 'commodities',
          'macro', 'macro_alt', 'sentiment',
          'prediction_market', 'weather', 'reserves',
        ], label: 'Family', default: 'all' },
        '--symbol':       { type: 'text', default: '', label: 'Symbol filter (optional)' },
        '--timeframe':    { type: 'select', options: ['1w', '1d', '1h', '15m'], label: 'Timeframe', default: '1h' },
        '--history-days': { type: 'text', default: '', label: 'History days (blank = latest only)' },
      } },
      { id: 'backfill-daemon', label: 'Deep Backfill', loading: true, flags: {
        '--once':          { type: 'confirm', label: 'Run once (no daemon loop)?', default: true },
        '--deep-all':      { type: 'confirm', label: 'Full rebuild? (force deep on every symbol, ignore freshness)', default: false },
        '--families':      { type: 'text', default: '', label: 'Families (comma-separated, blank = all)' },
        '--symbols':       { type: 'text', default: '', label: 'Symbols filter (comma-separated, blank = all)' },
        '--concurrency':   { type: 'text', default: '5', label: 'Symbols in parallel per provider' },
        '--interval-secs': { type: 'text', default: '1800', label: 'Loop interval seconds (daemon mode only)' },
      } },
      { id: 'stop-backfill-daemon', label: 'Stop Backfill Daemon', args: [] },
      { id: 'clear-api-cache', label: 'Clear API Cache', flags: {
        '--dry-run':   { type: 'confirm', label: 'Preview only (no deletion)?', default: true },
        '--ts':        { type: 'confirm', label: 'Also delete ts/ candle bins?', default: false },
        '--symbol':    { type: 'text', default: '', label: 'Symbol filter for ts/ bins (blank = all)' },
        '--timeframe': { type: 'text', default: '', label: 'Timeframe filter for ts/ bins (blank = all)' },
      } },
    ],
    backend: [
      { id: 'stats', prefix: ['backend'], label: 'Backend Stats', args: [] },
      { id: 'correlation', prefix: ['backend'], label: 'Pearson Correlation', loading: true, flags: {
        '--timeframe': { type: 'select', options: getCachedTimeframes, label: 'Timeframe' },
        '--max-bars': { type: 'text', default: '252', label: 'Lookback Period (Bars)' },
        '--method': { type: 'select', options: ['auto', 'pearson-returns', 'fx-returns', 'pearson-levels'], label: 'Correlation Method', default: 'auto' },
        '--drop-non-overlap': { type: 'confirm', label: 'Drop non-overlapping symbols automatically?', default: false },
      } },
      { id: 'visualize', prefix: ['backend'], label: 'Sigma bands', flags: {
        '--timeframe': { type: 'select', options: getCachedTimeframes, label: 'Timeframe' },
        '--window': { type: 'text', default: '20', label: 'Rolling window (bars)' },
        '--interval': { type: 'text', default: '30', label: 'Poll interval (seconds)' },
        '--no-poll': { type: 'confirm', label: 'One-shot (no live poll)?', default: false },
      } },
      { id: 'volatility-smile', prefix: ['backend'], label: 'Volatility Smile Surface', flags: {
        '--currency': { type: 'select', options: ['BTC', 'ETH', 'SOL'], label: 'Currency', default: 'BTC' },
      } },
      { id: 'net-greeks', prefix: ['backend'], label: 'Net Greeks Exposure', flags: {
        '--currency': { type: 'select', options: ['BTC', 'ETH', 'SOL'], label: 'Currency', default: 'BTC' },
      } },
      { id: 'options-bot-runner', prefix: ['backend'], label: 'Options Delta-Neutral Bot Runner', flags: {
        '--currency': { type: 'select', options: ['BTC', 'ETH', 'SOL'], label: 'Currency', default: 'BTC' },
        '--max-gamma': { type: 'text', default: '50', label: 'Max Net Gamma limit' },
        '--max-vega': { type: 'text', default: '10000', label: 'Max Net Vega limit' },
        '--dry-run': { type: 'confirm', label: 'Dry run only (no order placement)?', default: true },
      } },
      { id: 'polymarket-bundle', prefix: ['backend'], label: 'Polymarket Multi-Outcome Arbitrage Bundle', flags: {
        '--outcomes': { type: 'text', default: 'Candidate A:0.32,Candidate B:0.34,Candidate C:0.28', label: 'Outcomes & prices (Name:Price,...)' },
        '--shares': { type: 'text', default: '10', label: 'Target Shares' },
        '--dry-run': { type: 'confirm', label: 'Dry run only (no order placement)?', default: true },
      } },
    ],
    research: [
      { id: 'bt', label: 'Backtest (Prop-firm fit)', loading: true, flags: {
        '--strategy': { type: 'select', options: getRegisteredStrategies, label: 'Strategy' },
        '--timeframe': { type: 'select', options: getCachedTimeframes, label: 'Timeframe' },
        '--days': { type: 'text', default: '730', label: 'History window (days)' },
        '--allow-degraded': { type: 'confirm', label: 'Allow degraded data?', default: false },
      } },
      { id: 'mass-bt', label: 'Mass Backtest Matrix (All Strategies x All TFs)', loading: true, flags: {
        '--timeframes': { type: 'text', default: '5m,15m,30m,1h,4h,1d', label: 'Timeframes filter' },
        '--position-size-pct': { type: 'text', default: '0.1', label: 'Position allocation (0.01 - 1.0)' },
        '--days': { type: 'text', default: '0', label: 'History window (days, 0 = max)' },
        '--allow-degraded': { type: 'confirm', label: 'Allow degraded data?', default: true },
      } },
      { id: 'optimize', label: 'Optimize Indicators', loading: true, flags: {
        '--strategy': { type: 'select', options: getRegisteredStrategies, label: 'Strategy' },
        '--timeframe': { type: 'select', options: getCachedTimeframes, label: 'Timeframe' },
      } },
      { id: 'sweep', label: 'Global Proxy Sweep (Validation + Holdout)', loading: true, flags: {
        '--symbols': { type: 'text', default: 'all', label: 'Symbols (comma-separated or all)' },
        '--timeframes': { type: 'text', default: 'all', label: 'Timeframes (comma-separated or all)' },
        '--top-k': { type: 'text', default: '20', label: 'Top-K Leaders' },
      } },
      { id: 'edge-decay', label: 'Edge Decay (Rolling window alpha check)', loading: true, flags: {
        '--strategy': { type: 'select', options: getRegisteredStrategies, label: 'Strategy' },
        '--timeframe': { type: 'select', options: getCachedTimeframes, label: 'Timeframe' },
        '--symbol': { type: 'text', default: '', label: 'Symbol filter (optional)' },
      } },
      { id: 'bias', label: 'Bias Signal', loading: true, flags: {
        '--symbol': { type: 'text', default: 'BTCUSDT', label: 'Symbol' },
        '--no-backfill': { type: 'confirm', label: 'Skip auto-backfill?', default: false },
      } },
      { id: 'scorecard', label: 'Scorecard (EdgeFinder)', loading: true, flags: {
        '--schema': { type: 'select', options: ['2', '3'], label: 'Schema (3 = research shadow)', default: '2' },
        '--fixture': { type: 'select', options: ['', 'aapl-recorded', 'all-recorded'], label: 'Schema 3 fixture', default: '' },
        '--symbol': { type: 'text', default: '', label: 'Schema 3 workbench symbol' },
        '--state': { type: 'select', options: ['', 'eligible', 'degraded', 'excluded'], label: 'Schema 3 decision state', default: '' },
        '--family': { type: 'select', options: ['', 'crypto', 'equities', 'fx', 'indices', 'commodities', 'prediction_market'], label: 'Family filter (blank = all)' },
        '--tf': { type: 'text', default: '1h,4h,1d', label: 'Timeframes (comma-sep)' },
        '--direction': { type: 'select', options: ['', 'long', 'short', 'neutral'], label: 'Direction filter (blank = all)' },
        '--min-conf': { type: 'text', default: '0.3', label: 'Min confidence (0-1)' },
        '--top': { type: 'text', default: '50', label: 'Max rows' },
        '--allow-degraded': { type: 'confirm', label: 'Allow partial coverage?', default: false },
        '--no-backfill': { type: 'confirm', label: 'Skip auto-backfill?', default: true },
      } },
    ],
    ai: [
      { id: 'ml-predict', label: 'ML ONNX Model Inference (C++ engine)', loading: true, flags: {
        '--input': { type: 'text', default: '', label: 'Feature frame CSV path (blank = default)' },
      } },
      { id: 'ml-compare', label: 'ML Model Accuracy Comparison', loading: true, flags: {
        '--input': { type: 'text', default: '', label: 'Feature frame CSV path (blank = default)' },
      } },
      { id: 'models', label: 'Models Compare (quality gate)', flags: {
        '--timeframe': { type: 'select', options: getCachedTimeframes, label: 'Timeframe' },
      } },
      { id: 'agent', label: 'AI Trading Agent Task', flags: {
        '--query': { type: 'text', default: '', label: 'Task for the agent' },
      } },
      { id: 'strategy-explore', label: 'Autonomous AI Strategy Explorer', loading: true, flags: {
        '--once': { type: 'confirm', label: 'Single discovery cycle?', default: true },
        '--interval': { type: 'text', default: '30', label: 'Continuous Interval (minutes)' },
      } },
    ],
    settings: [
      { id: 'show',     prefix: ['settings'], label: 'Show Current Config', args: [] },
      { id: 'favorites', prefix: ['settings'], label: 'Favourite Symbols', args: [] },
      { id: 'timezone', prefix: ['settings'], label: 'Set Timezone', flags: {
        '--value': { type: 'select', options: TIMEZONE_OPTIONS, label: 'Timezone' },
      } },
      { id: 'layout',   prefix: ['settings'], label: 'Set Layout Preset', flags: {
        '--preset': { type: 'select', options: ['default', 'compact', 'research'], label: 'Preset', default: 'default' },
      } },
      { id: 'params',   prefix: ['settings'], label: 'Default Trading Params', flags: {
        '--position-size':       { type: 'text', default: '100',  label: 'Position size (USDC)' },
        '--stop-loss':           { type: 'text', default: '0.05', label: 'Stop loss %' },
        '--take-profit':         { type: 'text', default: '0.10', label: 'Take profit %' },
        '--min-edge':            { type: 'text', default: '0.05', label: 'Min edge threshold' },
        '--max-positions':       { type: 'text', default: '10',   label: 'Max open positions' },
        '--polling-interval':    { type: 'text', default: '60',   label: 'Polling interval (seconds)' },
      } },
      { id: 'flags',    prefix: ['settings'], label: 'Feature Flags', flags: {
        '--flag':  { type: 'select', options: [...VALID_FLAGS], label: 'Flag' },
        '--value': { type: 'select', options: ['true', 'false'], label: 'Enable?', default: 'false' },
      } },
      { id: 'alerts',   prefix: ['settings'], label: 'Alert Preferences', flags: {
        '--email': { type: 'confirm', label: 'Email alerts?', default: true },
        '--push':  { type: 'confirm', label: 'Push alerts?',  default: false },
      } },
      { id: 'reset',    prefix: ['settings'], label: 'Reset to Defaults', args: [] },
    ],
    account: [
      { id: 'auth-status', label: 'Auth Status (who am I)', args: [] },
      { id: 'login', label: 'Sign In', args: [] },
      { id: 'register', label: 'Create Account', args: [] },
      { id: 'logout', label: 'Sign Out', args: [] },
    ],
    trade: [
      { id: 'alpaca',       label: 'Alpaca', args: [] },
      { id: 'mt5',          label: 'MT5 / EA', args: [] },
      { id: 'add-platform', label: '+ Add Broker', args: [] },
      { id: 'favorites',    label: 'Favourite Symbols', prefix: ['trade'], args: [] },
      { id: 'auto-trade',   label: 'Auto-Trade Loop', flags: {
        '--interval': { type: 'text', default: '15', label: 'Interval (minutes)' },
        '--live':     { type: 'confirm', label: 'EXECUTE LIVE TRADES?', default: false },
      } },
      { id: 'positions', prefix: ['trade'], label: 'Positions', flags: {
        '--live': { type: 'confirm', label: 'Show LIVE account positions?', default: false },
      } },
      { id: 'strategy',   label: 'Strategy', args: [] },
      { id: 'prop-firms', label: 'Prop Firm', args: [] },
      { id: 'run',        label: 'Persistent Runners', args: [] },
    ],
    polymarket: [
      { id: 'portfolio',     prefix: ['polymarket'], get label(): string { const addr = getPmWalletAddress(); return `Portfolio${addr ? '  ·  ' + addr : ''}`; } },
      { id: 'markets',       prefix: ['polymarket'], label: 'Browse Active Markets' },
      { id: 'history',       prefix: ['polymarket'], label: 'Historical Price Data', loading: true, flags: {
        '--event': { type: 'text', default: 'fed_rate_cut_prob', label: 'Prediction event key' },
        '--history-days': { type: 'text', default: '30', label: 'Historical days' },
        '--timeframe': { type: 'select', options: ['1d', '1h', '15m'], label: 'Timeframe', default: '1h' },
      } },
      { id: 'backtest',      prefix: ['polymarket'], label: 'Backtest (Resolved markets P&L)', loading: true, flags: {
        '--strategy':        { type: 'select', options: ['low_prob_dip', 'mean_revert'], label: 'Strategy', default: 'low_prob_dip' },
        '--tag-id':          { type: 'text', default: '21', label: 'Gamma tag ID (21=crypto 2023+)' },
        '--days':            { type: 'text', default: '365', label: 'Days back to scan' },
        '--max-markets':     { type: 'text', default: '20', label: 'Max markets to test' },
        '--entry-threshold': { type: 'text', default: '0.15', label: 'Max entry price (low_prob_dip)' },
      } },
      { id: 'derive-creds',  prefix: ['polymarket'], label: 'Derive L2 API Credentials' },
      { id: 'health', prefix: ['bot'], label: 'Bot: Health Check (credentials, API, balance)' },
      { id: 'status', prefix: ['bot'], label: 'Bot: Status' },
      { id: 'cycle',  prefix: ['bot'], label: 'Bot: Run Cycle (dry-run)', flags: {
        '--live': { type: 'confirm', label: 'EXECUTE LIVE TRADES?', default: false },
      } },
      { id: 'run',    prefix: ['bot'], label: 'Bot: Start Loop', flags: {
        '--interval': { type: 'text', default: '15', label: 'Interval (minutes)' },
        '--live':     { type: 'confirm', label: 'EXECUTE LIVE TRADES?', default: false },
      } },
      { id: 'config', prefix: ['bot'], label: 'Bot: Enable',
        args: ['--key', 'enabled', '--value', 'true'] },
      { id: 'config', prefix: ['bot'], label: 'Bot: Disable',
        args: ['--key', 'enabled', '--value', 'false'] },
      { id: 'config', prefix: ['bot'], label: 'Bot: View / Edit Config', flags: {
        '--key':   { type: 'text', default: '', label: 'Config key (e.g. minEdgeThreshold)' },
        '--value': { type: 'text', default: '', label: 'New value' },
      } },
    ],
  },
};

module.exports = {
  ...COMMAND_MANIFEST,
  CATEGORIES: COMMAND_MANIFEST.categories,
  getCachedSymbols,
  getCachedTimeframes,
  getCachedUniverse,
  getRegisteredStrategies,
  getPmWalletAddress,
};

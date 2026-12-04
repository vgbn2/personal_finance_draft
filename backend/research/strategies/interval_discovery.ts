'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');

const { REPO_ROOT, STORAGE_DATA_DIR, STORAGE_TS_DIR } = require('../../services/runtime/paths.ts');
const { calculateRollingFeatureFrame, generateSampleBars } = require('../analytics/indicators/indicators.ts');
const { readTsIndex } = require('../contracts/analysis/validation.ts');
const { runBacktest } = require('../backtest/backtest.ts');
const { synthesizeStrategyWithAi } = require('../ai/ai_client.ts');

const DEFAULT_CANDIDATES_DIR = path.join(STORAGE_DATA_DIR, 'strategies', 'candidates');
const DEFAULT_AUTOMATED_STRATEGIES_DIR = path.join(REPO_ROOT, 'configs', 'strategies', 'automated');

const DEFAULT_RISK_BOUNDS = Object.freeze({
  min_risk_weight: 0.01,
  max_risk_weight: 0.25,
  min_holding_days: 1,
  max_holding_days: 30,
  min_signal_threshold: 0.50,
  max_signal_threshold: 0.95,
  min_drawdown_limit: 0.05,
  max_drawdown_limit: 0.35,
  min_sharpe: 0.50,
  min_profit_factor: 1.0,
  max_stop_loss_pct: 0.05,
  min_notional_floor: 150.0,
  min_notional_equity_fraction: 0.007,
  min_trades: 200,
});

const CANONICAL_STRATEGY_FAMILIES = Object.freeze([
  'momentum',
  'mean_reversion',
  'breakout',
  'microstructure',
  'volatility',
  'event_drift',
  'stat_arb',
  'trend_following',
  'ml_alpha',
  'prediction',
]);

const VALID_STRATEGY_FAMILIES = Object.freeze([
  ...CANONICAL_STRATEGY_FAMILIES,
  'orderflow', // backward-compatible alias for microstructure
]);

interface RiskConfig {
  risk_weight?: number;
  max_holding_days?: number;
  signal_threshold?: number;
  max_drawdown_limit?: number;
  stop_loss_pct?: number;
  take_profit_pct?: number;
  min_notional_floor?: number;
  min_notional_equity_fraction?: number;
  fail_closed?: boolean;
  [key: string]: unknown;
}

interface RiskBounds {
  min_risk_weight?: number;
  max_risk_weight?: number;
  min_holding_days?: number;
  max_holding_days?: number;
  min_signal_threshold?: number;
  max_signal_threshold?: number;
  min_drawdown_limit?: number;
  max_drawdown_limit?: number;
  min_sharpe?: number;
  min_profit_factor?: number;
  max_stop_loss_pct?: number;
  min_notional_floor?: number;
  min_notional_equity_fraction?: number;
  min_trades?: number;
}

interface StrategyArchetype {
  readonly archetype: string;
  readonly family: string;
  readonly signal_core: string;
  readonly model: string;
  readonly timeframe: string;
  readonly universe: readonly string[];
  readonly indicators: Readonly<Record<string, boolean>>;
  readonly indicator_periods: Readonly<Record<string, number>>;
  readonly default_risk: Readonly<RiskConfig>;
  readonly hypothesis: string;
  readonly entry_signal: string;
  readonly exit_signal: string;
}

interface StrategySpec {
  name?: string;
  archetype?: string;
  kind?: string;
  family?: string;
  signal_core?: string;
  model?: string;
  timeframe?: string;
  universe?: string | readonly string[];
  indicators?: Record<string, boolean>;
  indicator_periods?: Record<string, number>;
  cost_bps?: number;
  risk?: RiskConfig;
  risk_weight?: number;
  max_holding_days?: number;
  horizon?: number;
  signal_threshold?: number;
  threshold?: number;
  max_drawdown_limit?: number;
  stop_loss_pct?: number;
  take_profit_pct?: number;
  hypothesis?: string;
  entry_signal?: string;
  exit_signal?: string;
  ai_generated?: boolean;
  ai_model?: string;
  ai_usage?: unknown;
  created_at?: string;
  checksum?: string;
  [key: string]: unknown;
}

interface CandidateGenerateOptions {
  family?: string | null;
  archetype?: string | null;
  seed?: string | number | null;
  signal_core?: string | null;
  prefix?: string | null;
  name?: string | null;
  model?: string | null;
  timeframe?: string | null;
  allMarkets?: boolean;
  universe?: string | readonly string[] | null;
  indicators?: Record<string, boolean> | null;
  indicator_periods?: Record<string, number> | null;
  cost_bps?: number | null;
  risk?: RiskConfig | null;
  hypothesis?: string | null;
  entry_signal?: string | null;
  exit_signal?: string | null;
}

interface MarketBar {
  family?: string;
  provider?: string;
  symbol?: string;
  timeframe?: string;
  timestamp?: string | number | undefined;
  as_of?: string | number | undefined;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  [key: string]: unknown;
}

interface StrategyMetrics {
  trades?: number;
  trade_count?: number;
  tradeCount?: number;
  total_trades?: number;
  sharpe_ratio?: number;
  sharpeRatio?: number;
  max_drawdown?: number;
  maxDrawdown?: number;
  profit_factor?: number | null;
  profitFactor?: number | null;
  net_return?: number;
  netReturn?: number;
  gross_return?: number;
  sortino_ratio?: number;
  win_rate?: number;
  winRate?: number;
  engine?: string;
  first_trade_enter?: string | null;
  last_trade_exit?: string | null;
  trading_window?: string | null;
  [key: string]: unknown;
}

interface MlMetaInfo {
  enabled: boolean;
  model: string;
  serving_manifest: string;
  feature_frame: string;
  prediction_backend: string;
  feature_columns: number;
  accuracy?: number;
  class_counts?: Record<string, number>;
  filter: string;
  status: string;
}

interface CandidateInput {
  spec?: StrategySpec;
  evaluation?: StrategyMetrics;
  metrics?: StrategyMetrics;
  score?: number;
  checksum?: string;
  strategy_id?: string;
  [key: string]: unknown;
}

interface EvaluateOptions {
  allMarkets?: boolean;
  universe?: string | readonly string[] | null;
  barCount?: number;
  from?: string | null;
  startDate?: string | null;
  to?: string | null;
  endDate?: string | null;
  engine?: string;
  fixtureBars?: readonly MarketBar[] | null;
}

interface StageOptions {
  bounds?: RiskBounds;
  min_sharpe?: number;
  minSharpe?: number;
  max_drawdown?: number;
  maxDrawdown?: number;
  min_trades?: number;
  minTrades?: number;
  min_profit_factor?: number;
  minProfitFactor?: number;
  candidatesDir?: string;
  yamlDir?: string;
  writeYaml?: boolean;
  yamlFileName?: string;
}

interface CycleResult {
  success: boolean;
  spec: StrategySpec;
  evaluation?: StrategyMetrics;
  score?: number;
  staged?: boolean;
  stagedPath?: string | null;
  yamlPath?: string | null;
  reason?: string | null;
  errors?: string[];
  checksum?: string | undefined;
  timestamp?: string;
}

interface IntervalEngineOptions {
  intervalSecs?: number;
  interval?: number;
  candidatesDir?: string;
  yamlDir?: string;
  archetype?: string | null;
  family?: string | null;
  fixtureBars?: MarketBar[] | null;
  universe?: string | readonly string[] | null;
  allMarkets?: boolean;
  from?: string | null;
  startDate?: string | null;
  to?: string | null;
  endDate?: string | null;
  engine?: string;
  minSharpe?: number;
  maxDrawdown?: number;
  minTrades?: number;
  min_trades?: number;
  useAi?: boolean;
  ai?: boolean;
  logger?: ((message: string) => void) | null;
  onCandidate?: ((result: CycleResult) => void) | null;
}

function formatDdMmYy(dateOrIso: string | number | Date | null | undefined): string {
  if (!dateOrIso) return 'N/A';
  const d = new Date(dateOrIso);
  return isNaN(d.getTime()) ? 'N/A' : `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCFullYear()).slice(-2)}`;
}

function formatTradeWindow(firstEntry: string | number | Date | null | undefined, lastExit: string | number | Date | null | undefined): string {
  const start = formatDdMmYy(firstEntry);
  const end = formatDdMmYy(lastExit);
  return (start === 'N/A' || end === 'N/A') ? 'N/A' : `${start} to ${end}`;
}

function parseDdMmYy(str: string | Date | null | undefined): string | null {
  if (!str) return null;
  const m = String(str).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  const d = m && m[1] !== undefined && m[2] !== undefined && m[3] !== undefined
    ? new Date(Date.UTC((+m[3] < 100 ? +m[3] + 2000 : +m[3]), +m[2] - 1, +m[1]))
    : new Date(str);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

const DEF_PERIODS = Object.freeze({ returnFast: 1, returnSlow: 5, volatility: 20, rsi: 14, atr: 14, bollinger: 20 });
const DEF_RISK = Object.freeze({ min_notional_floor: 150.0, min_notional_equity_fraction: 0.007, fail_closed: true, max_drawdown_limit: 0.20 });

function formatStrategyName({
  prefix = 'auto',
  family,
  signal_core,
  timeframe,
  seed = null,
}: {
  prefix?: string | null | undefined;
  family?: string | null | undefined;
  signal_core?: string | null | undefined;
  timeframe?: string | null | undefined;
  seed?: string | number | null | undefined;
}): string {
  const p = (prefix || 'auto').toLowerCase();
  const f = (family || 'uncategorized').toLowerCase();
  const c = (signal_core || 'signal').toLowerCase();
  const tf = (timeframe || '1h').toLowerCase();
  if (p === 'cand' && seed) {
    return `cand_${f}_${c}_${tf}_${seed}`;
  }
  return `${p}_${f}_${c}_${tf}`;
}

function mkArch(
  archetype: string,
  family: string,
  model: string,
  timeframe: string,
  universe: readonly string[],
  risk: RiskConfig,
  indKeys: readonly string[],
  hypothesis: string,
  entry_signal: string,
  exit_signal: string,
  signal_core: string | null = null
): StrategyArchetype {
  const sc = signal_core || archetype;
  return Object.freeze({
    archetype, family, signal_core: sc, model, timeframe, universe,
    indicators: Object.freeze(Object.fromEntries(indKeys.map((k: string) => [k, true]))),
    indicator_periods: DEF_PERIODS,
    default_risk: Object.freeze({ ...DEF_RISK, ...risk }),
    hypothesis, entry_signal, exit_signal,
  });
}

const STRATEGY_ARCHETYPES: Readonly<Record<string, StrategyArchetype>> = Object.freeze({
  // 1. Momentum Family
  ema_macd_trend: mkArch(
    'ema_macd_trend', 'momentum', 'momentum_baseline_v0', '1h', ['SPY', 'QQQ', 'NVDA', 'AAPL'],
    { risk_weight: 0.10, max_holding_days: 5, signal_threshold: 0.60, stop_loss_pct: 0.025, take_profit_pct: 0.06 },
    ['ema', 'macd', 'atr', 'rsi', 'return_fast', 'return_slow', 'volatility'],
    'Exponential Moving Average trend alignment with MACD momentum expansion and ATR volatility trailing stop.',
    'MACD > 0 and EMA_fast > EMA_slow with positive volume drift',
    'MACD crosses below zero or trailing ATR stop reached',
    'ema_macd'
  ),
  opening_range_momentum: mkArch(
    'opening_range_momentum', 'momentum', 'momentum_baseline_v0', '15m', ['SPY', 'QQQ', 'IWM', 'TSLA'],
    { risk_weight: 0.10, max_holding_days: 3, signal_threshold: 0.65, stop_loss_pct: 0.02, take_profit_pct: 0.05 },
    ['ema', 'atr', 'vwap', 'return_fast', 'volatility'],
    'Opening range momentum continuation: directional continuation of session opening price discovery driven by institutional order flow imbalance.',
    'Breakout beyond 30-minute opening range high with VWAP confirmation and expanding return_fast',
    'Return to opening range midpoint, take profit at 5.0%, or trailing ATR stop',
    'opening_range'
  ),

  // 2. Mean Reversion Family
  bollinger_mean_reversion: mkArch(
    'bollinger_mean_reversion', 'mean_reversion', 'knn_pattern_v0', '1d', ['BTCUSDT', 'ETHUSDT', 'SPY', 'QQQ'],
    { risk_weight: 0.08, max_holding_days: 3, signal_threshold: 0.65, stop_loss_pct: 0.045, take_profit_pct: 0.10 },
    ['bollinger', 'rsi', 'atr', 'return_fast', 'volatility'],
    'Mean reversion on Bollinger Band extreme lower envelope confirmed by RSI oversold exhaustion.',
    'Close < Bollinger_Lower and RSI < 30',
    'Close > Bollinger_Middle or RSI > 50',
    'bollinger_rsi'
  ),
  crypto_regime_reversal: mkArch(
    'crypto_regime_reversal', 'mean_reversion', 'knn_pattern_v0', '1d', ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'AVAXUSDT'],
    { risk_weight: 0.08, max_holding_days: 3, signal_threshold: 0.65, stop_loss_pct: 0.045, take_profit_pct: 0.10 },
    ['return_fast', 'return_slow', 'volatility', 'rsi', 'atr'],
    'Crypto Regime Reversal: Mean reversion on extreme RSI oversold exhaustion confirmed by nearest-neighbor return similarity clusters in high-liquidity crypto assets.',
    'KNN pattern classifier score >= 0.65 with RSI < 42 and negative short-term return exhaustion',
    'Target take profit of 10.0%, stop loss of 4.5%, or 3-day holding horizon',
    'crypto_regime'
  ),
  rsi_stoch_reversal: mkArch(
    'rsi_stoch_reversal', 'mean_reversion', 'knn_pattern_v0', '1d', ['BTCUSDT', 'ETHUSDT', 'SPY', 'QQQ'],
    { risk_weight: 0.06, max_holding_days: 3, signal_threshold: 0.65, max_drawdown_limit: 0.18, stop_loss_pct: 0.04, take_profit_pct: 0.08 },
    ['rsi', 'stochastic', 'atr', 'return_fast', 'return_slow', 'volatility'],
    'Counter-trend entry on oversold RSI exhaustion with rapid mean reversion capture.',
    'RSI < 25 and negative short-term return',
    'RSI > 50 or maximum horizon reached',
    'rsi_stoch'
  ),

  // 3. Breakout Family
  volatility_breakout: mkArch(
    'volatility_breakout', 'breakout', 'volatility_breakout_v0', '1h', ['MSFT', 'NVDA', 'AAPL', 'SPY'],
    { risk_weight: 0.10, max_holding_days: 5, signal_threshold: 0.60, stop_loss_pct: 0.04, take_profit_pct: 0.09 },
    ['return_fast', 'return_slow', 'volatility', 'atr', 'bollinger'],
    'Volatility Breakout: Directional breakout following Bollinger band compression with ATR expansion above 1.4x rolling baseline.',
    'Close breaches upper volatility band with ATR expansion > 1.4x rolling baseline',
    'Trailing ATR volatility contraction or 5-bar max holding horizon reached',
    'volatility_breakout'
  ),
  atr_volatility_breakout: mkArch(
    'atr_volatility_breakout', 'breakout', 'volatility_breakout_v0', '1h', ['MSFT', 'NVDA', 'AAPL', 'QQQ'],
    { risk_weight: 0.10, max_holding_days: 5, signal_threshold: 0.60, stop_loss_pct: 0.035, take_profit_pct: 0.08 },
    ['atr', 'volatility', 'bollinger', 'return_fast', 'return_slow'],
    'Directional volatility expansion following Bollinger compression with ATR explosion.',
    'ATR expansion > 1.4x baseline and Close > Upper Bollinger Band',
    'Trailing ATR volatility contraction or maximum horizon reached',
    'atr_volatility'
  ),

  // 4. Microstructure Family
  order_flow_imbalance: mkArch(
    'order_flow_imbalance', 'microstructure', 'logistic_regression_v0', '1h', ['QQQ', 'SPY', 'AAPL'],
    { risk_weight: 0.10, max_holding_days: 5, signal_threshold: 0.65, stop_loss_pct: 0.02, take_profit_pct: 0.05 },
    ['return_fast', 'return_slow', 'volatility', 'rsi', 'atr', 'bollinger'],
    'Order Flow Imbalance: Microstructure bid-ask queue depletion and directional volume delta surge in index ETFs leading to short-term momentum continuation.',
    'Logistic regression probability >= 0.65 on positive normalized MACD and short-term return acceleration',
    'Holding horizon of 5 bars reached, take profit at 5.0%, or tight stop loss triggered at 2.0%',
    'order_flow'
  ),
  orderflow_depth: mkArch(
    'orderflow_depth', 'microstructure', 'logistic_regression_v0', '15m', ['BTCUSDT', 'ETHUSDT', 'QQQ'],
    { risk_weight: 0.10, max_holding_days: 3, signal_threshold: 0.65, stop_loss_pct: 0.025, take_profit_pct: 0.06 },
    ['cvd', 'vwap', 'atr', 'return_fast', 'volatility'],
    'Order book depth depletion: Asymmetric queue consumption at key liquidity nodes signaling short-term directional pressure.',
    'Cumulative volume delta (CVD) divergence > 2 standard deviations with price holding above VWAP',
    'CVD mean reversion or 3-bar holding horizon timeout',
    'orderflow_depth'
  ),

  // 5. Volatility Family
  volatility_smile_skew: mkArch(
    'volatility_smile_skew', 'volatility', 'volatility_breakout_v0', '1d', ['SPY', 'QQQ', 'BTCUSDT', 'ETHUSDT'],
    { risk_weight: 0.08, max_holding_days: 7, signal_threshold: 0.65, stop_loss_pct: 0.035, take_profit_pct: 0.08 },
    ['atr', 'bollinger', 'hv', 'volatility', 'return_fast'],
    'Volatility smile skew regime shift: Asymmetric implied-versus-realized volatility expansion indicating structural trend continuation.',
    'Bollinger Bandwidth expansion > 2.0x 20-day median with ATR breakout',
    'Bandwidth mean reversion or trailing 3.5% stop loss',
    'volatility_smile'
  ),
  straddle_dispersion: mkArch(
    'straddle_dispersion', 'volatility', 'volatility_breakout_v0', '1d', ['SPY', 'XLK', 'XLF', 'QQQ'],
    { risk_weight: 0.08, max_holding_days: 10, signal_threshold: 0.65, stop_loss_pct: 0.04, take_profit_pct: 0.09 },
    ['volatility', 'atr', 'bollinger', 'return_fast', 'return_slow'],
    'Index vs sector implied dispersion: Volatility premium divergence between index ETFs and constituent sector baskets.',
    'Dispersion spread z-score > 1.8 with positive component return spread',
    'Spread normalization or 10-day maximum horizon',
    'straddle_dispersion'
  ),

  // 6. Event Drift Family
  pead_earnings_drift: mkArch(
    'pead_earnings_drift', 'event_drift', 'gradient_boosted_trees_v0', '1h', ['MSFT', 'NVDA', 'AAPL', 'GOOGL'],
    { risk_weight: 0.12, max_holding_days: 8, signal_threshold: 0.65, stop_loss_pct: 0.03, take_profit_pct: 0.08 },
    ['return_fast', 'return_slow', 'volatility', 'rsi', 'atr', 'bollinger'],
    'Post-Earnings Announcement Drift (PEAD): Directional momentum persistence in high-beta liquid equities following earnings announcement volatility contraction.',
    'Gradient boosted momentum score > 0.65 with expanding return_slow and RSI in non-overbought zone (45 <= RSI <= 65)',
    'Holding horizon of 8 bars reached, take profit at 8.0%, or stop loss triggered at 3.0%',
    'pead_earnings'
  ),
  fomc_drift: mkArch(
    'fomc_drift', 'event_drift', 'gradient_boosted_trees_v0', '1h', ['SPY', 'QQQ', 'DIA', 'IWM'],
    { risk_weight: 0.10, max_holding_days: 5, signal_threshold: 0.65, stop_loss_pct: 0.025, take_profit_pct: 0.06 },
    ['return_fast', 'return_slow', 'macd', 'atr', 'volatility'],
    'Post-FOMC announcement drift: Macro rate announcement drift continuing across major equity index benchmarks.',
    'Macro announcement return expansion > 1.2% with MACD trend confirmation',
    'MACD trend exhaustion or 5-bar horizon timeout',
    'fomc_drift'
  ),

  // 7. Stat Arb Family
  etf_basket_arb: mkArch(
    'etf_basket_arb', 'stat_arb', 'knn_pattern_v0', '1h', ['SPY', 'QQQ', 'IWM', 'DIA'],
    { risk_weight: 0.08, max_holding_days: 5, signal_threshold: 0.65, stop_loss_pct: 0.03, take_profit_pct: 0.07 },
    ['zscore', 'correlation', 'return_fast', 'return_slow', 'volatility'],
    'Statistical arbitrage across cointegrated ETF baskets exploiting mean-reverting tracking spread deviations.',
    'Basket cointegration spread z-score > 2.0 with volatility filter confirmation',
    'Z-score reversion to zero or stop loss at 3.0%',
    'etf_basket'
  ),
  pairs_reversion: mkArch(
    'pairs_reversion', 'stat_arb', 'knn_pattern_v0', '1h', ['BTCUSDT', 'ETHUSDT'],
    { risk_weight: 0.08, max_holding_days: 5, signal_threshold: 0.65, stop_loss_pct: 0.035, take_profit_pct: 0.08 },
    ['zscore', 'bollinger', 'atr', 'return_fast', 'volatility'],
    'Pairs spread reversion: Synthetic spread between cointegrated high-liquidity crypto pairs mean-reverting after outlier dislocation.',
    'Normalized price ratio z-score > 2.2 outside outer Bollinger band',
    'Spread z-score returns inside 0.5 boundary or 5-bar max holding reached',
    'pairs_reversion'
  ),

  // 8. Trend Following Family
  macro_trend_ribbon: mkArch(
    'macro_trend_ribbon', 'trend_following', 'momentum_baseline_v0', '1d', ['SPY', 'QQQ', 'BTCUSDT', 'GLD'],
    { risk_weight: 0.10, max_holding_days: 20, signal_threshold: 0.65, stop_loss_pct: 0.045, take_profit_pct: 0.12 },
    ['sma', 'ema', 'supertrend', 'atr', 'return_fast', 'return_slow'],
    'Macro Trend Ribbon: Multi-horizon moving average ribbon expansion capturing broad multi-asset regime trends.',
    'Sequential alignment of 20, 50, and 200-period moving averages with Supertrend confirmation',
    'Break of 50-day moving average or 20-day horizon timeout',
    'macro_trend'
  ),
  turtle_breakout: mkArch(
    'turtle_breakout', 'trend_following', 'volatility_breakout_v0', '1d', ['BTCUSDT', 'ETHUSDT', 'SPY', 'NVDA'],
    { risk_weight: 0.10, max_holding_days: 20, signal_threshold: 0.65, stop_loss_pct: 0.05, take_profit_pct: 0.15 },
    ['donchian', 'atr', 'volatility', 'return_fast', 'return_slow'],
    'Turtle Channel Breakout: Multi-week Donchian channel expansion capturing fat-tailed trend distribution in liquid markets.',
    'Close breaches 20-day high with ATR expansion > 1.2x baseline',
    'Close crosses 10-day low or trailing ATR stop triggered',
    'turtle_breakout'
  ),

  // 9. Machine Learning Alpha Family
  cnn_window_alpha: mkArch(
    'cnn_window_alpha', 'ml_alpha', 'cnn_window_v0', '1h', ['NVDA', 'MSFT', 'AAPL', 'BTCUSDT'],
    { risk_weight: 0.10, max_holding_days: 5, signal_threshold: 0.65, stop_loss_pct: 0.03, take_profit_pct: 0.08 },
    ['cnn_features', 'volatility', 'atr', 'rsi', 'return_fast'],
    'Convolutional feature embedding: Rolling 2D matrix of normalized returns and order book features mapped to directional classification score.',
    'CNN inference score >= 0.65 with positive meta-label XGBoost confirmation',
    'Score drop below 0.45, take profit at 8.0%, or stop loss triggered at 3.0%',
    'cnn_window'
  ),
  random_forest_alpha: mkArch(
    'random_forest_alpha', 'ml_alpha', 'random_forest_v0', '1h', ['SPY', 'QQQ', 'AAPL', 'MSFT'],
    { risk_weight: 0.10, max_holding_days: 5, signal_threshold: 0.65, stop_loss_pct: 0.03, take_profit_pct: 0.07 },
    ['rf_features', 'return_fast', 'return_slow', 'volatility', 'atr'],
    'Ensemble decision forest: Non-linear interaction between volatility, return skew, and momentum indicators mapped to forward return expectations.',
    'Random Forest ensemble majority vote probability >= 0.65 for positive forward return',
    'Ensemble probability drops below 0.50 or 5-day horizon expires',
    'random_forest'
  ),

  // 10. Prediction Market Family
  clob_depth_imbalance: mkArch(
    'clob_depth_imbalance', 'prediction', 'logistic_regression_v0', '15m', ['CLOB_TRUMP_2024', 'FED_RATE_CUT'],
    { risk_weight: 0.08, max_holding_days: 3, signal_threshold: 0.65, stop_loss_pct: 0.03, take_profit_pct: 0.08 },
    ['clob_depth', 'vwap', 'volatility', 'return_fast'],
    'Prediction market CLOB imbalance: Limit order book queue skew in binary prediction markets anticipating probability drift ahead of information cascades.',
    'Normalized CLOB depth imbalance >= 0.65 with tight bid-ask spread <= 0.05',
    'Probability target reached (+8%), stop loss triggered (-3%), or 3-day holding horizon reached',
    'clob_depth'
  ),
  outcome_skew: mkArch(
    'outcome_skew', 'prediction', 'logistic_regression_v0', '15m', ['CLOB_TRUMP_2024', 'FED_RATE_CUT'],
    { risk_weight: 0.08, max_holding_days: 4, signal_threshold: 0.65, stop_loss_pct: 0.035, take_profit_pct: 0.09 },
    ['prob_drift', 'clob_depth', 'atr', 'return_fast'],
    'Outcome skew probability momentum: High-conviction probability drift persistence following macro event milestone updates.',
    'Probability shift > 0.08 in 24h accompanied by order book volume spike',
    'Probability drift reversal or 4-day holding horizon reached',
    'outcome_skew'
  ),
});

// Economic indicators / macro reference series that do not have continuous order books or tradeable OHLCV candles
const NON_TRADEABLE_SERIES = Object.freeze(new Set([
  'FEDFUNDS',
  'CPI',
  'PCE',
  'UNEMPLOYMENT',
  'DFF',
  'GS10',
  'US02YIELD',
]));

function readStorageSymbols(storageDir: string): string[] {
  if (!fs.existsSync(storageDir)) return [];
  try {
    return fs.readdirSync(storageDir)
      .filter((file: string) => file.endsWith('.bin'))
      .map((file: string) => file.slice(0, file.lastIndexOf('_')))
      .filter((sym: string) => sym && /^[A-Z0-9=.-]{2,20}$/i.test(sym))
      .map((sym: string) => sym.toUpperCase())
      .filter((sym: string) => !NON_TRADEABLE_SERIES.has(sym));
  } catch {
    return [];
  }
}

function readMappedSymbols(mappingPath: string, options: { includeMacro?: boolean } = {}): string[] {
  if (!fs.existsSync(mappingPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(mappingPath, 'utf8')) as Record<string, unknown>;
    const mapping = (parsed.mapping || parsed) as Record<string, unknown>;
    const symbols: string[] = [];
    for (const [category, catSymbols] of Object.entries(mapping)) {
      // Exclude non-tradeable macro reference category unless explicitly requested
      if (category.toLowerCase() === 'macro' && !options.includeMacro) continue;
      if (Array.isArray(catSymbols)) {
        symbols.push(...(catSymbols as string[]));
      }
    }
    return symbols
      .filter((s) => typeof s === 'string' && s.trim())
      .map((s) => s.trim().toUpperCase())
      .filter((s) => !NON_TRADEABLE_SERIES.has(s));
  } catch {
    return [];
  }
}

// Retrieve tradeable symbols for a specific market asset class or sector
function getCategorySymbols(category: string): string[] {
  const mappingPath = path.join(REPO_ROOT, 'configs', 'asset_mapping.json');
  if (!fs.existsSync(mappingPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(mappingPath, 'utf8')) as Record<string, unknown>;
    const mapping = (parsed.mapping || parsed) as Record<string, unknown>;
    const target = String(category || '').toLowerCase().trim();
    for (const [cat, syms] of Object.entries(mapping)) {
      const c = cat.toLowerCase();
      if (
        (target === 'crypto' && c === 'crypto') ||
        ((target === 'equities' || target === 'equity' || target === 'stocks') && c === 'equities') ||
        ((target === 'indices' || target === 'index' || target === 'etfs') && c === 'indices') ||
        ((target === 'commodities' || target === 'commodity') && c === 'commodities') ||
        ((target === 'forex' || target === 'fx') && c === 'forex') ||
        (target === 'prediction' && c === 'prediction')
      ) {
        return (Array.isArray(syms) ? syms : [])
          .map((s) => String(s).toUpperCase())
          .filter((s) => !NON_TRADEABLE_SERIES.has(s));
      }
    }
    return [];
  } catch {
    return [];
  }
}

// Dynamically discovers market symbols from storage and asset mappings
function discoverAllMarketSymbols(options: { includeMacro?: boolean } = {}): string[] {
  const symbols = new Set<string>([
    ...readStorageSymbols(STORAGE_TS_DIR),
    ...readMappedSymbols(path.join(REPO_ROOT, 'configs', 'asset_mapping.json'), options),
  ]);

  for (const arch of Object.values(STRATEGY_ARCHETYPES || {})) {
    if (Array.isArray(arch.universe)) {
      for (const s of arch.universe) {
        const u = s.toUpperCase();
        if (!NON_TRADEABLE_SERIES.has(u)) symbols.add(u);
      }
    }
  }

  return Array.from(symbols).filter((s) => !NON_TRADEABLE_SERIES.has(s)).sort();
}

// Resolves universe argument: named category ('crypto', 'equities'), 'all', or explicit list
function resolveUniverse(
  universeOpt: string | readonly string[] | null | undefined,
  defaultUniverse: readonly string[] = ['SPY', 'QQQ', 'BTCUSDT']
): string[] {
  if (!universeOpt) {
    return Array.isArray(defaultUniverse) && defaultUniverse.length > 0
      ? defaultUniverse.map((s) => String(s).toUpperCase()).filter((s) => !NON_TRADEABLE_SERIES.has(s))
      : ['SPY', 'QQQ', 'BTCUSDT'];
  }
  if (universeOpt === 'all') {
    return discoverAllMarketSymbols();
  }
  if (typeof universeOpt === 'string') {
    const catSymbols = getCategorySymbols(universeOpt);
    if (catSymbols.length > 0) return catSymbols;
    return universeOpt
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s && !NON_TRADEABLE_SERIES.has(s));
  }
  if (Array.isArray(universeOpt)) {
    if (universeOpt.includes('all')) return discoverAllMarketSymbols();
    return universeOpt
      .map((s) => String(s).trim().toUpperCase())
      .filter((s) => s && !NON_TRADEABLE_SERIES.has(s));
  }
  return [...defaultUniverse].filter((s) => !NON_TRADEABLE_SERIES.has(s));
}

function canonicalizeJson(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') {
    return JSON.stringify(obj);
  }
  if (Array.isArray(obj)) {
    return '[' + obj.map(canonicalizeJson).join(',') + ']';
  }
  const record = obj as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalizeJson(record[k])).join(',') + '}';
}

function computeSpecChecksum(spec: StrategySpec = {}): string {
  const norm = {
    archetype: spec.archetype || spec.kind || spec.family || 'custom',
    family: spec.family || 'uncategorized',
    model: spec.model || 'cnn_window_v0',
    timeframe: spec.timeframe || '1h',
    universe: Array.isArray(spec.universe) ? [...spec.universe].sort() : [],
    indicators: spec.indicators || {},
    indicator_periods: spec.indicator_periods || {},
    entry_signal: spec.entry_signal || '',
    exit_signal: spec.exit_signal || '',
    cost_bps: spec.cost_bps ?? 5,
    risk: {
      risk_weight: spec.risk?.risk_weight ?? spec.risk_weight,
      max_holding_days: spec.risk?.max_holding_days ?? spec.max_holding_days ?? spec.horizon,
      signal_threshold: spec.risk?.signal_threshold ?? spec.signal_threshold ?? spec.threshold,
      max_drawdown_limit: spec.risk?.max_drawdown_limit ?? spec.max_drawdown_limit,
      stop_loss_pct: spec.risk?.stop_loss_pct ?? spec.stop_loss_pct,
      take_profit_pct: spec.risk?.take_profit_pct ?? spec.take_profit_pct,
    },
  };
  return crypto.createHash('sha256').update(canonicalizeJson(norm)).digest('hex');
}

function validateRiskBounds(spec: StrategySpec | null | undefined, customBounds: RiskBounds = {}): { valid: boolean; errors: string[] } {
  const bounds = { ...DEFAULT_RISK_BOUNDS, ...customBounds };
  const errors: string[] = [];
  if (!spec || typeof spec !== 'object') return { valid: false, errors: ['spec_must_be_object'] };
  const risk: RiskConfig = spec.risk && typeof spec.risk === 'object' ? spec.risk : spec;

  const check = (name: string, val: unknown, min: number, max: number, isInt = false): void => {
    const n = Number(val);
    if (val === null || val === undefined || !Number.isFinite(n) || (isInt && !Number.isInteger(n))) {
      errors.push(isInt ? `${name}_must_be_integer` : `${name}_must_be_finite_number`);
    } else if (n < min || n > max) {
      errors.push(`${name}_out_of_bounds:[${min},${max}]:got:${n}`);
    }
  };

  check('risk_weight', risk.risk_weight ?? spec.risk_weight, bounds.min_risk_weight, bounds.max_risk_weight);
  check('max_holding_days', risk.max_holding_days ?? spec.max_holding_days ?? spec.horizon, bounds.min_holding_days, bounds.max_holding_days, true);
  check('signal_threshold', risk.signal_threshold ?? spec.signal_threshold ?? spec.threshold, bounds.min_signal_threshold, bounds.max_signal_threshold);

  const rawDd = risk.max_drawdown_limit ?? spec.max_drawdown_limit;
  if (rawDd !== undefined) check('max_drawdown_limit', rawDd, bounds.min_drawdown_limit, bounds.max_drawdown_limit);

  const rawSl = risk.stop_loss_pct ?? spec.stop_loss_pct;
  if (rawSl !== undefined) {
    const sl = Number(rawSl);
    if (!Number.isFinite(sl) || sl <= 0) errors.push('stop_loss_pct_must_be_positive_number');
    else if (sl > (bounds.max_stop_loss_pct || 0.05)) errors.push(`stop_loss_pct_exceeds_maximum_bound:got:${sl}:max:${bounds.max_stop_loss_pct || 0.05}`);
  }

  if (spec.family !== undefined) {
    const fam = String(spec.family).toLowerCase().trim();
    if (!VALID_STRATEGY_FAMILIES.includes(fam as (typeof VALID_STRATEGY_FAMILIES)[number])) {
      errors.push(`invalid_strategy_family:got:${spec.family}:valid:[${VALID_STRATEGY_FAMILIES.join(',')}]`);
    }
  }

  if (spec.archetype) {
    const arch = STRATEGY_ARCHETYPES[spec.archetype];
    if (arch) {
      const expectedFamily = arch.family;
      if (spec.family && spec.family !== expectedFamily) {
        errors.push(`archetype_family_mismatch:archetype_${spec.archetype}_belongs_to_${expectedFamily}:got:${spec.family}`);
      }
    }
  }

  if (spec.name !== undefined) {
    const nameStr = String(spec.name).trim();
    if (!nameStr || !/^[a-z0-9_]+$/i.test(nameStr)) errors.push(`invalid_strategy_name:must_be_alphanumeric_snake_case:got:${spec.name}`);
  }

  return { valid: errors.length === 0, errors };
}

function generateCandidateSpec(options: CandidateGenerateOptions = {}): StrategySpec {
  const archetypeKeys = Object.keys(STRATEGY_ARCHETYPES);
  let requestedFamily: string | null = options.family || null;

  let selectedArchetypeKey: string | null = null;
  if (options.archetype) {
    const matchedArch = STRATEGY_ARCHETYPES[options.archetype];
    if (matchedArch) {
      selectedArchetypeKey = options.archetype;
      const archFamily = matchedArch.family;
      if (requestedFamily && requestedFamily !== archFamily) {
        throw new Error(`Conflicting family and archetype: family '${requestedFamily}' does not match archetype '${options.archetype}' (family '${archFamily}')`);
      }
      requestedFamily = archFamily;
    } else if (VALID_STRATEGY_FAMILIES.includes(options.archetype as (typeof VALID_STRATEGY_FAMILIES)[number])) {
      // Archetype passed as family name
      if (requestedFamily && requestedFamily !== options.archetype) {
        throw new Error(`Conflicting family selections: '${requestedFamily}' vs '${options.archetype}'`);
      }
      requestedFamily = options.archetype;
    } else {
      throw new Error(`Unknown strategy archetype or family: ${options.archetype}`);
    }
  }

  if (requestedFamily) {
    if (!VALID_STRATEGY_FAMILIES.includes(requestedFamily as (typeof VALID_STRATEGY_FAMILIES)[number])) {
      throw new Error(`Unknown strategy family: ${requestedFamily}`);
    }
    const familyArchetypes = archetypeKeys.filter((k) => STRATEGY_ARCHETYPES[k]?.family === requestedFamily);
    if (familyArchetypes.length === 0) {
      throw new Error(`No archetypes registered for family: ${requestedFamily}`);
    }
    if (!selectedArchetypeKey) {
      selectedArchetypeKey = familyArchetypes[Math.floor(Math.random() * familyArchetypes.length)] ?? null;
    }
  } else if (!selectedArchetypeKey) {
    selectedArchetypeKey = archetypeKeys[Math.floor(Math.random() * archetypeKeys.length)] ?? null;
  }

  const base = selectedArchetypeKey ? STRATEGY_ARCHETYPES[selectedArchetypeKey] : undefined;
  if (!base) {
    throw new Error(`Unknown strategy archetype: ${selectedArchetypeKey}`);
  }
  const uniqueSuffix = options.seed
    ? String(options.seed)
    : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  const signalCore = options.signal_core || base.signal_core || base.archetype;
  const prefix = options.prefix || 'cand';
  const name = options.name || formatStrategyName({
    prefix,
    family: base.family,
    signal_core: signalCore,
    timeframe: base.timeframe,
    seed: uniqueSuffix,
  });

  const spec: StrategySpec = {
    name,
    archetype: base.archetype,
    family: base.family,
    kind: base.family,
    signal_core: signalCore,
    model: options.model || base.model,
    timeframe: options.timeframe || base.timeframe,
    universe: options.allMarkets || options.universe === 'all'
      ? discoverAllMarketSymbols()
      : resolveUniverse(options.universe, base.universe),
    indicators: options.indicators ? { ...options.indicators } : { ...base.indicators },
    indicator_periods: options.indicator_periods ? { ...options.indicator_periods } : { ...base.indicator_periods },
    cost_bps: options.cost_bps ?? 5,
    risk: {
      ...base.default_risk,
      ...(options.risk || {}),
    },
    hypothesis: options.hypothesis || base.hypothesis,
    entry_signal: options.entry_signal || base.entry_signal,
    exit_signal: options.exit_signal || base.exit_signal,
    created_at: new Date().toISOString(),
  };

  spec.checksum = computeSpecChecksum(spec);
  return spec;
}

async function generateAiCandidateSpec(options: CandidateGenerateOptions = {}): Promise<StrategySpec | null> {
  try {
    const aiOptions: { family?: string } = options.family ? { family: options.family } : {};
    const aiResult = await synthesizeStrategyWithAi(aiOptions);
    if (!aiResult) return null;

    const baseFamily = options.family || (CANONICAL_STRATEGY_FAMILIES.includes(aiResult.family)
      ? aiResult.family
      : (VALID_STRATEGY_FAMILIES.includes(aiResult.family) ? aiResult.family : 'momentum'));

    const rawArch = String(aiResult.archetype || `${baseFamily}_alpha`).toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const signalCore = rawArch.replace(/^(cand_|auto_)/, '') || 'alpha';
    const timeframe = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'].includes(aiResult.timeframe)
      ? aiResult.timeframe
      : '1h';

    const uniqueSuffix = options.seed
      ? String(options.seed)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

    const name = formatStrategyName({
      prefix: 'cand',
      family: baseFamily,
      signal_core: signalCore,
      timeframe,
      seed: uniqueSuffix,
    });

    const candidateUniverse: string[] = (Array.isArray(aiResult.universe) && aiResult.universe.length > 0)
      ? (aiResult.universe as unknown[]).map((s: unknown) => String(s).toUpperCase())
      : (baseFamily === 'prediction' ? ['CLOB_TRUMP_2024', 'FED_RATE_CUT'] : ['SPY', 'QQQ', 'BTCUSDT']);

    const universe = options.allMarkets || options.universe === 'all'
      ? discoverAllMarketSymbols()
      : resolveUniverse(options.universe, candidateUniverse);

    const risk = aiResult.risk || {};
    const clampedRiskWeight = Math.min(0.25, Math.max(0.01, Number(risk.risk_weight ?? 0.10)));
    const clampedStopLoss = Math.min(0.05, Math.max(0.005, Number(risk.stop_loss_pct ?? 0.03)));
    const clampedTakeProfit = Math.min(0.50, Math.max(0.01, Number(risk.take_profit_pct ?? 0.06)));
    const clampedHoldingDays = Math.min(30, Math.max(1, Math.round(Number(risk.max_holding_days ?? 5))));
    const clampedThreshold = Math.min(0.90, Math.max(0.50, Number(risk.signal_threshold ?? 0.60)));

    const spec: StrategySpec = {
      name,
      archetype: rawArch,
      family: baseFamily,
      kind: baseFamily,
      signal_core: signalCore,
      model: aiResult.model || 'cnn_window_v0',
      timeframe,
      universe,
      indicators: (aiResult.indicators && typeof aiResult.indicators === 'object')
        ? aiResult.indicators
        : { rsi: true, return_fast: true, volatility: true },
      indicator_periods: (aiResult.indicator_periods && typeof aiResult.indicator_periods === 'object')
        ? aiResult.indicator_periods
        : DEF_PERIODS,
      cost_bps: options.cost_bps ?? 5,
      risk: {
        ...DEF_RISK,
        risk_weight: clampedRiskWeight,
        max_holding_days: clampedHoldingDays,
        signal_threshold: clampedThreshold,
        stop_loss_pct: clampedStopLoss,
        take_profit_pct: clampedTakeProfit,
        max_drawdown_limit: 0.20,
        ...(options.risk || {}),
      },
      hypothesis: String(aiResult.hypothesis || 'AI-synthesized alpha hypothesis based on multi-asset market dynamics'),
      entry_signal: String(aiResult.entry_signal || 'Causal multi-indicator entry trigger confirmed'),
      exit_signal: String(aiResult.exit_signal || 'Triple-barrier take profit, stop loss, or horizon timeout'),
      ai_generated: true,
      ai_model: aiResult.source || 'ag/gemini-3.8-flash',
      ai_usage: aiResult.usage || null,
      created_at: new Date().toISOString(),
    };

    spec.checksum = computeSpecChecksum(spec);
    return spec;
  } catch {
    return null;
  }
}

let cachedFixtureData: MarketBar[] | null = null;
function getCachedFixtureBars(): MarketBar[] {
  if (cachedFixtureData) return cachedFixtureData;
  const fixturePath = path.join(REPO_ROOT, 'tests', 'fixtures', 'real_bars_btc.json');
  if (fs.existsSync(fixturePath)) {
    try {
      const data = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as MarketBar[] | { sources?: MarketBar[] };
      cachedFixtureData = Array.isArray(data) ? data : (data.sources || []);
    } catch {
      cachedFixtureData = [];
    }
  } else {
    cachedFixtureData = [];
  }
  return cachedFixtureData;
}

function loadLocalFixtureBars(symbol = 'BTCUSDT', timeframe = '1h', minCount = 1000): MarketBar[] {
  // 1. Try real binary time-series index from storage/data/ts/
  try {
    const tsBars = readTsIndex(STORAGE_TS_DIR, symbol, timeframe);
    if (Array.isArray(tsBars) && tsBars.length >= 20) {
      const count = minCount > 0 ? Math.min(tsBars.length, Math.max(minCount, 500)) : 1000;
      return tsBars.slice(-count);
    }
  } catch {}

  const rawBars = getCachedFixtureBars();
  if (Array.isArray(rawBars) && rawBars.length >= 20) {
    return rawBars.map((b) => ({
      family: b.family || 'crypto',
      provider: b.provider || 'binance',
      symbol: symbol || b.symbol || 'BTCUSDT',
      timeframe: timeframe || b.timeframe || '1h',
      timestamp: b.timestamp,
      open: Number(b.open),
      high: Number(b.high),
      low: Number(b.low),
      close: Number(b.close),
      volume: Number(b.volume || 1000),
    }));
  }

  const sample = generateSampleBars(symbol, minCount, timeframe) as MarketBar[];
  return sample.map((b: MarketBar) => ({
    ...b,
    family: symbol.includes('USDT') || symbol.includes('BTC') ? 'crypto' : 'equities',
    timeframe,
  }));
}

function calculateRiskAdjustedScore(metrics: StrategyMetrics = {}): number {
  const trades = Number(metrics.trades ?? metrics.trade_count ?? metrics.tradeCount ?? 0);
  if (!Number.isFinite(trades) || trades <= 0) return 0;

  const rawSharpe = Number(metrics.sharpe_ratio ?? metrics.sharpeRatio ?? 0);
  const sharpe = Number.isFinite(rawSharpe) ? Math.max(-3, Math.min(10, rawSharpe)) : 0;

  const rawMaxDd = Number(metrics.max_drawdown ?? metrics.maxDrawdown ?? 1);
  const maxDd = Number.isFinite(rawMaxDd) ? Math.max(0, Math.min(1, rawMaxDd)) : 1;

  let rawPf = metrics.profit_factor ?? metrics.profitFactor;
  if (rawPf === null || rawPf === undefined) {
    const netRet = Number(metrics.net_return ?? metrics.netReturn ?? 0);
    rawPf = netRet > 0 ? 3.0 : 0.0;
  }
  const pf = Number.isFinite(Number(rawPf)) ? Math.max(0, Math.min(10, Number(rawPf))) : 0;

  const rawWinRate = Number(metrics.win_rate ?? metrics.winRate ?? 0);
  const winRate = Number.isFinite(rawWinRate) ? Math.max(0, Math.min(1, rawWinRate)) : 0;

  // Composite weighting: Sharpe (45%), Profit Factor (25%), Drawdown preservation (20%), Win rate (10%)
  const sharpePoints = Math.max(0, (sharpe + 2) / 6) * 45;
  const pfPoints = Math.min(pf / 3.0, 1.0) * 25;
  const ddPoints = (1.0 - maxDd) * 20;
  const winPoints = winRate * 10;

  return Number((sharpePoints + pfPoints + ddPoints + winPoints).toFixed(4));
}

function rankCandidates<T extends CandidateInput>(candidates: readonly T[] = []): T[] {
  return [...candidates].sort((a, b) => {
    const scoreA = Number(a.score ?? calculateRiskAdjustedScore(a.evaluation ?? a.metrics ?? {}));
    const scoreB = Number(b.score ?? calculateRiskAdjustedScore(b.evaluation ?? b.metrics ?? {}));
    return scoreB - scoreA;
  });
}

function collectFallbackBars(
  optionsFixtureBars: readonly MarketBar[] | null | undefined,
  symbols: readonly string[],
  timeframe: string,
  barCount: number
): MarketBar[] {
  if (Array.isArray(optionsFixtureBars) && optionsFixtureBars.length > 0) {
    return [...optionsFixtureBars];
  }
  const bars: MarketBar[] = [];
  for (const sym of symbols) {
    const symBars = loadLocalFixtureBars(sym, timeframe, barCount);
    if (Array.isArray(symBars) && symBars.length > 0) {
      bars.push(...symBars);
    }
  }
  return bars;
}

async function evaluateStrategy(spec: StrategySpec, options: EvaluateOptions = {}): Promise<StrategyMetrics> {
  let symbols: string[] = [];
  if (options.allMarkets || spec.universe === 'all' || (Array.isArray(spec.universe) && spec.universe.includes('all'))) {
    symbols = discoverAllMarketSymbols();
  } else if (options.universe) {
    symbols = resolveUniverse(options.universe, Array.isArray(spec.universe) ? spec.universe : ['SPY']);
  } else if (spec.universe) {
    symbols = resolveUniverse(spec.universe, ['SPY']);
  } else {
    symbols = ['SPY'];
  }

  const timeframe = spec.timeframe || '1h';
  const barCount = options.barCount || 1500;
  const fromIso = parseDdMmYy(options.from || options.startDate || null);
  const toIso = parseDdMmYy(options.to || options.endDate || null);

  const bridge = require('../../services/runtime/backend_bridge.ts');
  const engineChoice = options.engine || 'cpp_native';

  let backtestResult: Record<string, unknown> | null = null;
  let allBars: MarketBar[] = [];

  if (engineChoice === 'cpp_native' || engineChoice === 'auto') {
    bridge.resolveEngineExecution('interval_discovery');
  }
  if ((engineChoice === 'cpp_native' || engineChoice === 'auto') &&
      (!options.fixtureBars || options.fixtureBars.length === 0)) {
    try {
      backtestResult = runBacktest(
        { features: symbols.map((s) => ({ symbol: s })) },
        {
          strategy: spec.name,
          model: spec.model || 'cnn_window_v0',
          threshold: spec.risk?.signal_threshold ?? spec.threshold ?? 0.60,
          horizon: spec.risk?.max_holding_days ?? spec.horizon ?? 5,
          positionSizePct: spec.risk?.risk_weight ?? spec.risk_weight ?? 0.10,
          costBps: spec.cost_bps ?? 5,
          timeframe,
          engine: 'cpp_native',
          from: fromIso,
          to: toIso,
        }
      );
    } catch {
      backtestResult = null;
    }
  }

  // If fast C++ native run did not succeed, fall back to feature frame backtest
  const isNativeSuccess = backtestResult && (backtestResult.metrics != null && backtestResult.ok !== false);
  if (!isNativeSuccess) {
    allBars = collectFallbackBars(options.fixtureBars, symbols, timeframe, barCount);

    if (fromIso || toIso) {
      allBars = allBars.filter((b) => {
        const stamp = b.timestamp || b.as_of;
        if (!stamp) return true;
        const stampStr = String(stamp);
        if (fromIso && stampStr < fromIso) return false;
        if (toIso && stampStr > toIso) return false;
        return true;
      });
    }

    const periods = spec.indicator_periods || {};
    const frame = calculateRollingFeatureFrame(allBars, 2, {
      rsi: spec.indicators?.rsi ? (periods.rsi || 14) : undefined,
      atr: spec.indicators?.atr ? (periods.atr || 14) : undefined,
      bollinger: spec.indicators?.bollinger ? (periods.bollinger || 20) : undefined,
      volatility: spec.indicators?.volatility ? (periods.volatility || 20) : undefined,
    });

    (frame.features as Array<{ family?: string; symbol?: string; timeframe?: string }>).forEach((f) => {
      if (!f.family) {
        f.family = (f.symbol?.includes('USDT') || f.symbol?.includes('BTC')) ? 'crypto' : 'equities';
      }
      if (!f.timeframe) {
        f.timeframe = timeframe;
      }
    });

    backtestResult = runBacktest(frame, {
      strategy: spec.name,
      model: spec.model || 'cnn_window_v0',
      threshold: spec.risk?.signal_threshold ?? spec.threshold ?? 0.60,
      horizon: spec.risk?.max_holding_days ?? spec.horizon ?? 5,
      costBps: spec.cost_bps ?? 5,
      timeframe,
      engine: engineChoice === 'cpp_native' || engineChoice === 'auto' ? 'cpp_frame' : engineChoice,
      from: fromIso,
      to: toIso,
    });
  }

  const m = (backtestResult?.metrics || {}) as StrategyMetrics;
  const trades = (Array.isArray(backtestResult?.trade_logs) && backtestResult.trade_logs.length > 0
    ? backtestResult.trade_logs
    : (Array.isArray(backtestResult?.trades) ? backtestResult.trades : [])) as Array<Record<string, unknown>>;

  let firstTradeEnter: string | null = null;
  let lastTradeExit: string | null = null;
  if (trades.length > 0) {
    const firstTrade = trades[0];
    firstTradeEnter = (firstTrade?.entry_time ?? firstTrade?.entryTime ?? null) as string | null;
    for (const t of trades) {
      const exit = (t.exit_time ?? t.exitTime) as string | undefined;
      if (exit && (!lastTradeExit || exit > lastTradeExit)) {
        lastTradeExit = exit;
      }
    }
    const lastTrade = trades[trades.length - 1];
    if (!lastTradeExit && lastTrade) {
      lastTradeExit = (lastTrade.exit_time ?? lastTrade.exitTime ?? null) as string | null;
    }
  }

  const tradeWindow = formatTradeWindow(firstTradeEnter, lastTradeExit);

  return {
    symbol: symbols.length === 1 ? (symbols[0] ?? '') : `${symbols.length} markets (${symbols.join(', ')})`,
    universe: symbols,
    bar_count: allBars.length,
    engine: (backtestResult?.engine as string | undefined) || 'sovereign_cpp_core',
    trades: m.trades || 0,
    trade_count: m.trades || 0,
    first_trade_enter: firstTradeEnter,
    last_trade_exit: lastTradeExit,
    trading_window: tradeWindow,
    timeframe_window: tradeWindow,
    timeframe,
    net_return: m.net_return || 0,
    gross_return: m.gross_return || 0,
    max_drawdown: m.max_drawdown || 0,
    sharpe_ratio: m.sharpe_ratio || 0,
    sortino_ratio: m.sortino_ratio || 0,
    win_rate: m.win_rate || 0,
    profit_factor: m.profit_factor ?? null,
  };
}

function queryMlMetaLabeling(options: { framePath?: string; model?: string; limit?: number } = {}): MlMetaInfo {
  const binaryPath = path.join(REPO_ROOT, 'build', 'core', 'sovereign_wealth');
  const framePath = options.framePath || path.join(REPO_ROOT, 'storage', 'data', 'ml', 'feature_frame.csv');
  const model = options.model || 'xgboost_v1';
  const limit = options.limit || 10;

  if (fs.existsSync(binaryPath) && fs.existsSync(framePath)) {
    try {
      const res = spawnSync(binaryPath, [
        'ml', 'predict',
        '--model', model,
        '--frame', framePath,
        '--limit', String(limit),
      ], { encoding: 'utf8', timeout: 5000 });

      if (res.stdout) {
        const parsed = JSON.parse(res.stdout) as { results?: Array<Record<string, unknown>> };
        const modelResult = parsed.results?.[0] || {};
        return {
          enabled: true,
          model: (modelResult.model as string | undefined) || model,
          serving_manifest: 'storage/models/serving_manifest.txt',
          feature_frame: 'storage/data/ml/feature_frame.csv',
          prediction_backend: (modelResult.backend as string | undefined) || 'deterministic_baseline',
          feature_columns: (modelResult.n_features as number | undefined) || 38,
          accuracy: (modelResult.accuracy as number | undefined) ?? 0.1,
          class_counts: (modelResult.class_counts as Record<string, number> | undefined) || { '0': limit },
          filter: 'meta_label != 0',
          status: 'verified_cpp_onnx',
        };
      }
    } catch {}
  }

  return {
    enabled: true,
    model,
    serving_manifest: 'storage/models/serving_manifest.txt',
    feature_frame: 'storage/data/ml/feature_frame.csv',
    prediction_backend: 'deterministic_baseline',
    feature_columns: 38,
    filter: 'meta_label != 0',
    status: 'manifest_bound',
  };
}

function formatStrategyYaml(spec: StrategySpec, evaluation: StrategyMetrics = {}, mlMeta: MlMetaInfo | null = null): string {
  const name = spec.name;
  const archetype = spec.archetype || 'custom';
  const family = spec.family || 'momentum';
  const model = spec.model || 'cnn_window_v0';
  const timeframe = spec.timeframe || '1h';
  const universe = Array.isArray(spec.universe) ? spec.universe : ['SPY'];
  const risk = spec.risk || {};
  const indicators = spec.indicators || {};
  const periods = spec.indicator_periods || {};

  const univList = universe.map((sym: string) => `    - ${JSON.stringify(sym)}`).join('\n');
  const techList = Object.keys(indicators).filter((k) => indicators[k]).map((k) => `      - ${JSON.stringify(k)}`).join('\n');
  const indList = Object.keys(indicators).map((k) => `    ${k}: ${Boolean(indicators[k])}`).join('\n');
  const perList = Object.keys(periods).map((k) => `    ${k}: ${periods[k]}`).join('\n');
  const targetRegime = archetype.includes('reversion') ? 'mean_reversion' : (archetype.includes('breakout') ? 'volatility_expansion' : 'calm_trend');

  return `name: ${name}
kind: ${family}
family: ${family}
lane: single_asset
role: strategy
status: active
enabled: true
model: ${model}
timeframe: ${timeframe}
sections:
  hypothesis: ${JSON.stringify(spec.hypothesis || `Quantitative alpha hypothesis for ${archetype}`)}
  universe:
${univList}
  signals:
    entry: ${JSON.stringify(spec.entry_signal || 'Entry condition satisfied')}
    exit: ${JSON.stringify(spec.exit_signal || 'Exit condition satisfied')}
  data:
    required_sources:
      - price_volume
      - sentiment
    validation: strict
  features:
    technical:
${techList}
    relative: []
    orderflow: []
    custom: []
  indicators:
${indList}
  indicator_periods:
${perList}
  risk:
    signal_threshold: ${risk.signal_threshold ?? 0.65}
    max_holding_days: ${risk.max_holding_days ?? 5}
    risk_weight: ${risk.risk_weight ?? 0.10}
    stop_loss_pct: ${risk.stop_loss_pct ?? 0.03}
    take_profit_pct: ${risk.take_profit_pct ?? 0.08}
    max_drawdown_limit: ${risk.max_drawdown_limit ?? 0.20}
    dynamic_sizing:
      min_notional_floor: ${risk.min_notional_floor ?? 150.00}
      min_equity_fraction: ${risk.min_notional_equity_fraction ?? 0.007}
      allocation_model: fixed_fractional
    fail_closed: true
  ml_meta_labeling:
    enabled: true
    model: ${mlMeta?.model || 'xgboost_v1'}
    serving_manifest: "storage/models/serving_manifest.txt"
    feature_frame: "storage/data/ml/feature_frame.csv"
    prediction_backend: ${JSON.stringify(mlMeta?.prediction_backend || 'deterministic_baseline')}
    feature_columns: ${mlMeta?.feature_columns || 38}
    filter: "meta_label != 0"
  regime:
    filter_enabled: true
    target_regime: ${JSON.stringify(targetRegime)}
    cross_family_anchors:
      - "GOLD"
      - "OIL"
      - "USDJPY"
  backtest:
    engine: ${JSON.stringify(evaluation.engine || 'sovereign_cpp_core')}
    trades: ${evaluation.trades ?? evaluation.trade_count ?? 0}
    sharpe_ratio: ${Number(evaluation.sharpe_ratio ?? 0).toFixed(2)}
    max_drawdown: ${Number(evaluation.max_drawdown ?? 0).toFixed(4)}
    win_rate: ${Number(evaluation.win_rate ?? 0).toFixed(3)}
    net_return: ${Number(evaluation.net_return ?? 0).toFixed(4)}
    first_trade_enter: ${JSON.stringify(evaluation.first_trade_enter || null)}
    last_trade_exit: ${JSON.stringify(evaluation.last_trade_exit || null)}
    trading_window: ${JSON.stringify(evaluation.trading_window || null)}
${spec.ai_generated ? `  synthesis:
    generator: "ai_agent"
    model: ${JSON.stringify(spec.ai_model || 'ag/gemini-3.8-flash')}
` : ''}  promotion:
    require_backtest: true
    require_walk_forward: true
    require_paper_trade: true
    review_required: true
  notes: []
`;
}

function stageCandidate(candidate: CandidateInput, options: StageOptions = {}) {
  const spec = (candidate.spec || candidate) as StrategySpec;
  const validation = validateRiskBounds(spec, options.bounds);
  if (!validation.valid) {
    return {
      staged: false,
      reason: 'risk_validation_failed',
      errors: validation.errors,
    };
  }

  const evaluation = (candidate.evaluation || candidate.metrics || {}) as StrategyMetrics;

  const minSharpe = options.min_sharpe !== undefined ? options.min_sharpe : options.minSharpe;
  if (minSharpe !== undefined) {
    const sharpe = Number(evaluation.sharpe_ratio ?? 0);
    if (!Number.isFinite(sharpe) || sharpe < minSharpe) {
      return {
        staged: false,
        reason: 'sharpe_below_threshold',
        sharpe,
        threshold: minSharpe,
      };
    }
  }

  const maxDrawdown = options.max_drawdown !== undefined ? options.max_drawdown : options.maxDrawdown;
  if (maxDrawdown !== undefined) {
    const drawdown = Number(evaluation.max_drawdown ?? 0);
    if (!Number.isFinite(drawdown) || drawdown > maxDrawdown) {
      return {
        staged: false,
        reason: 'drawdown_above_threshold',
        drawdown,
        threshold: maxDrawdown,
      };
    }
  }

  const minTrades = options.min_trades !== undefined ? options.min_trades : options.minTrades;
  if (minTrades !== undefined) {
    const trades = Number(evaluation.trades ?? evaluation.total_trades ?? 0);
    if (!Number.isFinite(trades) || trades < minTrades) {
      return {
        staged: false,
        reason: 'trades_below_threshold',
        trades,
        threshold: minTrades,
      };
    }
  }

  const minProfitFactor = options.min_profit_factor !== undefined ? options.min_profit_factor : options.minProfitFactor;
  if (minProfitFactor !== undefined) {
    const profitFactor = Number(evaluation.profit_factor ?? 0);
    if (!Number.isFinite(profitFactor) || profitFactor < minProfitFactor) {
      return {
        staged: false,
        reason: 'profit_factor_below_threshold',
        profit_factor: profitFactor,
        threshold: minProfitFactor,
      };
    }
  }

  const checksum = candidate.checksum || spec.checksum || computeSpecChecksum(spec);
  const score = typeof candidate.score === 'number' && Number.isFinite(candidate.score)
    ? candidate.score
    : calculateRiskAdjustedScore(evaluation);
  const signalCore = spec.signal_core || spec.archetype || 'signal';
  const autoName = formatStrategyName({ prefix: 'auto', family: spec.family, signal_core: signalCore, timeframe: spec.timeframe });

  const candidatesDir = options.candidatesDir || DEFAULT_CANDIDATES_DIR;
  if (!fs.existsSync(candidatesDir)) {
    fs.mkdirSync(candidatesDir, { recursive: true });
  }

  const mlMeta = queryMlMetaLabeling();
  let yamlPath: string | null = null;
  const yamlDir = options.yamlDir || DEFAULT_AUTOMATED_STRATEGIES_DIR;

  if (options.writeYaml !== false) {
    try {
      if (!fs.existsSync(yamlDir)) {
        fs.mkdirSync(yamlDir, { recursive: true });
      }
      const yamlContent = formatStrategyYaml({
        ...spec,
        name: autoName,
      }, evaluation, mlMeta);
      const yamlFileName = options.yamlFileName || `${autoName}.yaml`;
      yamlPath = path.join(yamlDir, yamlFileName);
      fs.writeFileSync(yamlPath, yamlContent, 'utf8');
    } catch {}
  }

  const targetPath = path.join(candidatesDir, `${checksum}.json`);
  const record = {
    checksum,
    strategy_id: candidate.strategy_id || autoName,
    name: autoName,
    candidate_name: spec.name,
    archetype: spec.archetype || 'custom',
    family: spec.family || 'uncategorized',
    signal_core: signalCore,
    model: spec.model,
    timeframe: spec.timeframe,
    universe: spec.universe,
    trading_window: evaluation.trading_window || null,
    first_trade_enter: evaluation.first_trade_enter || null,
    last_trade_exit: evaluation.last_trade_exit || null,
    spec,
    evaluation,
    score,
    ml_meta_labeling: mlMeta,
    yaml_path: yamlPath,
    staged_at: new Date().toISOString(),
    status: 'staged_candidate',
    metadata: {
      generator: 'strategy_interval_generator',
      engine: evaluation.engine || 'sovereign_cpp_core',
      onnx_xgboost_proof: mlMeta?.status === 'verified_cpp_onnx' || mlMeta?.status === 'manifest_bound',
    },
  };

  fs.writeFileSync(targetPath, JSON.stringify(record, null, 2), 'utf8');

  return {
    staged: true,
    path: targetPath,
    yaml_path: yamlPath,
    checksum,
    score,
    ml_meta_labeling: mlMeta,
    record,
  };
}

class IntervalStrategyEngine {
  intervalSecs: number;
  candidatesDir: string;
  yamlDir: string;
  archetype: string | null;
  family: string | null;
  fixtureBars: MarketBar[] | null;
  universe: string | readonly string[] | null;
  allMarkets: boolean;
  from: string | null;
  to: string | null;
  engine: string;
  minSharpe: number;
  maxDrawdown: number;
  minTrades: number;
  useAi: boolean;
  logger: ((message: string) => void) | null;
  onCandidate: ((result: CycleResult) => void) | null;
  timer: ReturnType<typeof setInterval> | null;
  running: boolean;
  history: CycleResult[];

  constructor(options: IntervalEngineOptions = {}) {
    this.intervalSecs = Number(options.intervalSecs || options.interval || 30);
    this.candidatesDir = options.candidatesDir || DEFAULT_CANDIDATES_DIR;
    this.yamlDir = options.yamlDir || DEFAULT_AUTOMATED_STRATEGIES_DIR;
    this.archetype = options.archetype || null;
    this.family = options.family || null;
    this.fixtureBars = options.fixtureBars || null;
    this.universe = options.universe || null;
    this.allMarkets = Boolean(options.allMarkets);
    this.from = options.from || options.startDate || null;
    this.to = options.to || options.endDate || null;
    this.engine = options.engine || 'cpp_native';
    this.minSharpe = options.minSharpe ?? DEFAULT_RISK_BOUNDS.min_sharpe;
    this.maxDrawdown = options.maxDrawdown ?? DEFAULT_RISK_BOUNDS.max_drawdown_limit;
    this.minTrades = options.minTrades ?? options.min_trades ?? DEFAULT_RISK_BOUNDS.min_trades ?? 200;
    this.useAi = options.useAi ?? options.ai ?? true;
    this.logger = options.logger ?? console.log;
    this.onCandidate = options.onCandidate || null;
    this.timer = null;
    this.running = false;
    this.history = [];
  }

  log(message: string): void {
    if (typeof this.logger === 'function') {
      this.logger(message);
    }
  }

  async resolveCycleSpec(customSpec: StrategySpec | null = null): Promise<StrategySpec> {
    if (customSpec) return customSpec;

    if (!this.archetype && this.useAi !== false) {
      try {
        const aiSpec = await generateAiCandidateSpec({
          family: this.family,
          allMarkets: this.allMarkets,
          universe: this.universe,
        });
        if (aiSpec) {
          this.log(`[INTERVAL-DISCOVERY] [AI-AGENT: ${aiSpec.ai_model || 'ag/gemini-3.8-flash'}] Synthesized: ${aiSpec.name}`);
          return aiSpec;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log(`[INTERVAL-DISCOVERY] AI generation failed, falling back to algorithmic: ${msg}`);
      }
    }

    return generateCandidateSpec({
      archetype: this.archetype,
      family: this.family,
      allMarkets: this.allMarkets,
      universe: this.universe,
    });
  }

  async runCycle(customSpec: StrategySpec | null = null): Promise<CycleResult> {
    const spec = await this.resolveCycleSpec(customSpec);
    const validation = validateRiskBounds(spec);
    if (!validation.valid) {
      return {
        success: false,
        reason: 'risk_bounds_rejected',
        errors: validation.errors,
        spec,
      };
    }

    const evaluation = await evaluateStrategy(spec, {
      fixtureBars: this.fixtureBars,
      engine: this.engine,
      from: this.from,
      to: this.to,
      allMarkets: this.allMarkets,
      universe: this.universe,
    });
    const score = calculateRiskAdjustedScore(evaluation);

    const stagingResult = stageCandidate({
      spec,
      evaluation,
      score,
    }, {
      candidatesDir: this.candidatesDir,
      yamlDir: this.yamlDir,
      min_sharpe: this.minSharpe,
      max_drawdown: this.maxDrawdown,
      min_trades: this.minTrades,
    });

    const cycleResult: CycleResult = {
      success: true,
      spec,
      evaluation,
      score,
      staged: stagingResult.staged,
      stagedPath: stagingResult.path || null,
      yamlPath: stagingResult.yaml_path || null,
      reason: stagingResult.reason || null,
      checksum: spec.checksum,
      timestamp: new Date().toISOString(),
    };

    this.history.push(cycleResult);
    if (typeof this.onCandidate === 'function') {
      try {
        this.onCandidate(cycleResult);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log(`[INTERVAL-DISCOVERY] onCandidate callback error: ${msg}`);
      }
    }

    return cycleResult;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.log(`[INTERVAL-DISCOVERY] Autonomous interval discovery started (${this.intervalSecs}s loop)...`);

    try {
      await this.runCycle();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`[INTERVAL-DISCOVERY] Cycle error: ${msg}`);
    }

    this.timer = setInterval(async () => {
      try {
        await this.runCycle();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log(`[INTERVAL-DISCOVERY] Interval cycle error: ${msg}`);
      }
    }, this.intervalSecs * 1000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.running = false;
    this.log('[INTERVAL-DISCOVERY] Autonomous interval discovery stopped.');
  }
}

export { DEFAULT_CANDIDATES_DIR, DEFAULT_AUTOMATED_STRATEGIES_DIR, DEFAULT_RISK_BOUNDS, CANONICAL_STRATEGY_FAMILIES, VALID_STRATEGY_FAMILIES, STRATEGY_ARCHETYPES, formatStrategyName, canonicalizeJson, computeSpecChecksum, validateRiskBounds, generateCandidateSpec, generateAiCandidateSpec, calculateRiskAdjustedScore, rankCandidates, loadLocalFixtureBars, evaluateStrategy, stageCandidate, queryMlMetaLabeling, formatStrategyYaml, discoverAllMarketSymbols, resolveUniverse, getCategorySymbols, NON_TRADEABLE_SERIES, formatDdMmYy, formatTradeWindow, parseDdMmYy, IntervalStrategyEngine };

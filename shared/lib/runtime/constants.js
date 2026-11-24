'use strict';

/**
 * Canonical runtime constants across Sovereign JS layer.
 * Mirrors backend/cpp_core/src/utils/constants.hpp.
 */
module.exports = Object.freeze({
  MATH: Object.freeze({
    BPS_DIVISOR: 10000,
    PERCENT_MULTIPLIER: 100,
    TRADING_DAYS_PER_YEAR: 252,
  }),
  DURATIONS_MS: Object.freeze({
    ONE_MINUTE: 60_000,
    ONE_HOUR: 3_600_000,
    FOUR_HOURS: 14_400_000,
    TWELVE_HOURS: 43_200_000,
    ONE_DAY: 86_400_000,
    THREE_DAYS: 259_200_000,
  }),
  LOCK_DEFAULTS: Object.freeze({
    TIMEOUT_MS: 30_000,
    RETRY_MS: 25,
    STALE_MS: 300_000,
  }),
  RISK: Object.freeze({
    DEFAULT_MAX_DRAWDOWN: 0.30,
    DEFAULT_MAX_CONCENTRATION: 0.25,
    MAX_GAMMA: 50.0,
    MAX_VEGA: 10000.0,
    MAX_DELTA: 5.0,
  }),
  POLYMARKET: Object.freeze({
    MAX_ENTRY_PRICE: 0.15,
    MAX_SPREAD: 0.08,
    RESOLUTION_THRESHOLD: 0.95,
    MIN_EDGE: 0.02,
    EDGE_CAPTURE_RATIO: 0.50,
  }),
  INDICATORS: Object.freeze({
    RSI_PERIOD: 14,
    RSI_OVERBOUGHT: 70,
    RSI_OVERSOLD: 30,
    RSI_NEUTRAL: 50,
    MACD_FAST: 12,
    MACD_SLOW: 26,
    MACD_SIGNAL: 9,
    BOLLINGER_PERIOD: 20,
    BOLLINGER_STDDEV: 2.0,
    ATR_PERIOD: 14,
    SMA_SLOW: 50,
    SMA_TREND: 200,
    STOCHASTIC_K: 14,
    STOCHASTIC_D: 3,
    DEFAULT_KALMAN_Q: 0.001,
    DEFAULT_KALMAN_R: 1.0,
  }),
  COSTS: Object.freeze({
    DEFAULT_FEE_BPS: 2.0,
    DEFAULT_SLIPPAGE_BPS: 3.0,
    DEFAULT_IMPACT_COEFF: 0.1,
  }),
});

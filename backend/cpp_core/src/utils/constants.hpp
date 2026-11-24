#pragma once

#include <cstddef>
#include <string_view>

// ============================================================================
// Macro Definition Layer (#define for C/Legacy Preprocessor Compatibility)
// ============================================================================

// Strategy & Backtest defaults
#define SOVEREIGN_DEFAULT_FEE_BPS          2.0
#define SOVEREIGN_DEFAULT_SLIPPAGE_BPS     3.0
#define SOVEREIGN_DEFAULT_IMPACT_COEFF     0.1

// Indicators
#define SOVEREIGN_PERIOD_RSI               14U
#define SOVEREIGN_RSI_OVERBOUGHT           70.0
#define SOVEREIGN_RSI_OVERSOLD             30.0
#define SOVEREIGN_RSI_NEUTRAL_LEVEL        50.0
#define SOVEREIGN_STRENGTH_NEUTRAL         0.5

#define SOVEREIGN_PERIOD_MACD_FAST         12U
#define SOVEREIGN_PERIOD_MACD_SLOW         26U
#define SOVEREIGN_PERIOD_MACD_SIGNAL       9U

#define SOVEREIGN_PERIOD_SMA_SLOW          50U
#define SOVEREIGN_PERIOD_SMA_TREND         200U

#define SOVEREIGN_PERIOD_STOCHASTIC        14U
#define SOVEREIGN_PERIOD_STOCH_SIGNAL      3U

#define SOVEREIGN_PERIOD_RETURN_FAST       1U
#define SOVEREIGN_PERIOD_RETURN_SLOW       5U

#define SOVEREIGN_PERIOD_ATR               14U
#define SOVEREIGN_PERIOD_BOLLINGER         20U
#define SOVEREIGN_MULTIPLIER_BOLLINGER     2.0
#define SOVEREIGN_PERIOD_VOLATILITY        20U

#define SOVEREIGN_DEFAULT_KALMAN_Q         0.001
#define SOVEREIGN_DEFAULT_KALMAN_R         1.0

// Statistics & Math
#define SOVEREIGN_TRADING_DAYS_PER_YEAR    252.0
#define SOVEREIGN_DEFAULT_RISK_FREE_RATE   0.0
#define SOVEREIGN_PERCENT_MULTIPLIER       100.0
#define SOVEREIGN_BPS_DIVISOR              10000.0

// Risk Management Limits
#define SOVEREIGN_DEFAULT_MAX_DRAWDOWN     0.30
#define SOVEREIGN_DEFAULT_MAX_CONC         0.25
#define SOVEREIGN_DEFAULT_MAX_DELTA        5.0
#define SOVEREIGN_DEFAULT_MAX_GAMMA        50.0
#define SOVEREIGN_DEFAULT_MAX_VEGA         10000.0

// Canonical File Paths
#define SOVEREIGN_PATH_STORAGE_TS          "storage/data/ts"
#define SOVEREIGN_PATH_CACHE_DIR           "storage/data/cache"
#define SOVEREIGN_PATH_SNAPSHOT_CACHE      "storage/data/cache/last_fetch.json"
#define SOVEREIGN_PATH_HISTORY_CACHE       "storage/data/cache/backtest_history.json"
#define SOVEREIGN_PATH_EQUITIES_PARTITION  "storage/data/cache/equities/backtest_history.json"
#define SOVEREIGN_PATH_QUALITY_REPORT      "storage/data/cache/data_quality_report.json"
#define SOVEREIGN_PATH_KILL_SWITCH         "storage/data/cache/kill_switch.lock"
#define SOVEREIGN_PATH_MODELS_DIR          "storage/models"
#define SOVEREIGN_PATH_BACKTEST_ARTIFACT   "data/backtests/latest_backtest.json"
#define SOVEREIGN_PATH_CONFIG_DATA_SOURCES "configs/markets/data_sources.yaml"

// Regular Expression Patterns
#define SOVEREIGN_REGEX_SYMBOL             "^[A-Z0-9][A-Z0-9._-]{0,31}$"
#define SOVEREIGN_REGEX_TIMEFRAME          "^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|1w|1M|1mo)$"

// ============================================================================
// Modern C++20 Namespaced Constexpr Layer
// ============================================================================

namespace sovereign {
namespace constants {

// Strategy & Backtest defaults
constexpr double DEFAULT_FEE_BPS = SOVEREIGN_DEFAULT_FEE_BPS;
constexpr double DEFAULT_SLIPPAGE_BPS = SOVEREIGN_DEFAULT_SLIPPAGE_BPS;
constexpr double DEFAULT_IMPACT_COEFF = SOVEREIGN_DEFAULT_IMPACT_COEFF;

// Indicators
constexpr std::size_t PERIOD_RSI = SOVEREIGN_PERIOD_RSI;
constexpr double RSI_OVERBOUGHT = SOVEREIGN_RSI_OVERBOUGHT;
constexpr double RSI_OVERSOLD = SOVEREIGN_RSI_OVERSOLD;
constexpr double RSI_NEUTRAL_LEVEL = SOVEREIGN_RSI_NEUTRAL_LEVEL;
constexpr double STRENGTH_NEUTRAL = SOVEREIGN_STRENGTH_NEUTRAL;

constexpr std::size_t PERIOD_MACD_FAST = SOVEREIGN_PERIOD_MACD_FAST;
constexpr std::size_t PERIOD_MACD_SLOW = SOVEREIGN_PERIOD_MACD_SLOW;
constexpr std::size_t PERIOD_MACD_SIGNAL = SOVEREIGN_PERIOD_MACD_SIGNAL;

constexpr std::size_t PERIOD_SMA_SLOW = SOVEREIGN_PERIOD_SMA_SLOW;
constexpr std::size_t PERIOD_SMA_TREND = SOVEREIGN_PERIOD_SMA_TREND;

constexpr std::size_t PERIOD_STOCHASTIC = SOVEREIGN_PERIOD_STOCHASTIC;
constexpr std::size_t PERIOD_STOCHASTIC_SIGNAL = SOVEREIGN_PERIOD_STOCH_SIGNAL;

constexpr std::size_t PERIOD_RETURN_FAST = SOVEREIGN_PERIOD_RETURN_FAST;
constexpr std::size_t PERIOD_RETURN_SLOW = SOVEREIGN_PERIOD_RETURN_SLOW;

constexpr std::size_t PERIOD_ATR = SOVEREIGN_PERIOD_ATR;
constexpr std::size_t PERIOD_BOLLINGER = SOVEREIGN_PERIOD_BOLLINGER;
constexpr double MULTIPLIER_BOLLINGER = SOVEREIGN_MULTIPLIER_BOLLINGER;
constexpr std::size_t PERIOD_VOLATILITY = SOVEREIGN_PERIOD_VOLATILITY;

constexpr double DEFAULT_KALMAN_Q = SOVEREIGN_DEFAULT_KALMAN_Q;
constexpr double DEFAULT_KALMAN_R = SOVEREIGN_DEFAULT_KALMAN_R;

// Statistics & Math
constexpr double TRADING_DAYS_PER_YEAR = SOVEREIGN_TRADING_DAYS_PER_YEAR;
constexpr double DEFAULT_RISK_FREE_RATE = SOVEREIGN_DEFAULT_RISK_FREE_RATE;
constexpr double PERCENT_MULTIPLIER = SOVEREIGN_PERCENT_MULTIPLIER;
constexpr double BPS_DIVISOR = SOVEREIGN_BPS_DIVISOR;

// Risk Management Limits
constexpr double DEFAULT_MAX_DRAWDOWN_LIMIT = SOVEREIGN_DEFAULT_MAX_DRAWDOWN;
constexpr double DEFAULT_MAX_CONCENTRATION = SOVEREIGN_DEFAULT_MAX_CONC;
constexpr double DEFAULT_MAX_DELTA = SOVEREIGN_DEFAULT_MAX_DELTA;
constexpr double DEFAULT_MAX_GAMMA = SOVEREIGN_DEFAULT_MAX_GAMMA;
constexpr double DEFAULT_MAX_VEGA = SOVEREIGN_DEFAULT_MAX_VEGA;

// Canonical File Paths
constexpr std::string_view DEFAULT_STORAGE_TS = SOVEREIGN_PATH_STORAGE_TS;
constexpr std::string_view DEFAULT_CACHE_DIR = SOVEREIGN_PATH_CACHE_DIR;
constexpr std::string_view DEFAULT_HISTORY_CACHE = SOVEREIGN_PATH_HISTORY_CACHE;
constexpr std::string_view DEFAULT_EQUITIES_PARTITION = SOVEREIGN_PATH_EQUITIES_PARTITION;
constexpr std::string_view DEFAULT_SNAPSHOT_CACHE = SOVEREIGN_PATH_SNAPSHOT_CACHE;
constexpr std::string_view DEFAULT_QUALITY_REPORT = SOVEREIGN_PATH_QUALITY_REPORT;
constexpr std::string_view DEFAULT_KILL_SWITCH = SOVEREIGN_PATH_KILL_SWITCH;
constexpr std::string_view DEFAULT_MODELS_DIR = SOVEREIGN_PATH_MODELS_DIR;
constexpr std::string_view DEFAULT_BACKTEST_ARTIFACT = SOVEREIGN_PATH_BACKTEST_ARTIFACT;
constexpr std::string_view DEFAULT_CONFIG_DATA_SOURCES = SOVEREIGN_PATH_CONFIG_DATA_SOURCES;

// Regular Expression Patterns
constexpr std::string_view REGEX_SYMBOL = SOVEREIGN_REGEX_SYMBOL;
constexpr std::string_view REGEX_TIMEFRAME = SOVEREIGN_REGEX_TIMEFRAME;

} // namespace constants
} // namespace sovereign

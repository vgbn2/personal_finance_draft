#pragma once

#include "../utils/constants.hpp"

namespace sovereign {

struct RiskLimits {
    double max_drawdown{constants::DEFAULT_MAX_DRAWDOWN_LIMIT};
    bool fail_closed{true};
    double max_concentration{constants::DEFAULT_MAX_CONCENTRATION};
};

struct OptionsGreeks {
    double delta{0.0};
    double gamma{0.0};
    double vega{0.0};
    double theta{0.0};
};

struct OptionsRiskLimits {
    double max_gamma{constants::DEFAULT_MAX_GAMMA};
    double max_vega{constants::DEFAULT_MAX_VEGA};
    double max_delta{constants::DEFAULT_MAX_DELTA};
    bool fail_closed{true};
};

struct RiskDecision {
    bool approved{false};
    bool halt_trading{true};
    double observed_drawdown{0.0};
    double limit{0.0};
    const char* reason{"uninitialized"};
};

} // namespace sovereign

#include "research/analytics/strategies/strategy_sweep_evaluator.hpp"
#include "research/backtest/walk_forward_split.hpp"

#include <cmath>
#include <iostream>
#include <span>
#include <string>
#include <vector>

namespace {

int failures = 0;

void check(bool condition, const char* message) {
    if (condition) {
        std::cout << "[PASS] " << message << '\n';
    } else {
        std::cerr << "[FAIL] " << message << '\n';
        ++failures;
    }
}

std::vector<sovereign::OhlcvBar> trendingBars(std::size_t count) {
    std::vector<sovereign::OhlcvBar> bars;
    bars.reserve(count);
    for (std::size_t i = 0; i < count; ++i) {
        const double close = 100.0 + static_cast<double>(i) * 0.4
            + (i % 7U == 0U ? -0.2 : 0.1);
        bars.push_back({"TEST", std::to_string(i), "1d", close - 0.1,
            close + 0.3, close - 0.3, close, 1000.0 + static_cast<double>(i),
            "fixture", "fixture"});
    }
    return bars;
}

} // namespace

int main() {
    const auto split = sovereign::buildWalkForwardBarSplit(240U, 60U, 0.60, 0.20);
    check(split.valid(240U), "walk-forward split accepts explicit 60/20/20 contract");
    check(split.train_end == 144U, "walk-forward split preserves train boundary");
    check(split.validation_end == 192U, "walk-forward split preserves validation boundary");

    auto bars = trendingBars(180U);
    sovereign::strategies::SweepStrategyParams params;
    params.rsi_period = params.atr_period = params.bollinger_period = params.volatility_period = 5U;
    params.threshold = 0.50;
    params.holding_period = 2U;
    constexpr std::size_t scoring_start = 60U;
    const auto scored = sovereign::strategies::StrategySweepEvaluator::evaluateStrategy(
        bars, params, 0.0, scoring_start);
    check(scored.equity_curve.points.size() <= bars.size() - scoring_start + 1U,
        "warm-up bars do not enter scored equity statistics");
    check(scored.trades.empty() || std::stoull(scored.trades.front().entry_time) >= scoring_start,
        "first scored trade cannot begin before scoring boundary");

    auto trial = sovereign::strategies::StrategySweepEvaluator::evaluateTrial(
        std::span<const sovereign::OhlcvBar>(bars).first(100U),
        std::span<const sovereign::OhlcvBar>(bars).subspan(40U, 100U),
        "TEST", "1d", params, 0.0, scoring_start);
    check(trial.selection_eligible, "validation evidence marks the fixture trial eligible");
    // Input overlap is indicator warm-up only: scoring starts 60 bars into each
    // slice, so train <100, validation >=100 and holdout >=140 are disjoint.
    check(!trial.train_result.trades.empty()
        && std::stoull(trial.train_result.trades.back().exit_time) < 100U,
        "training exits before validation scoring begins");
    check(!trial.validation_result.trades.empty()
        && std::stoull(trial.validation_result.trades.front().entry_time) >= 100U
        && std::stoull(trial.validation_result.trades.back().exit_time) < 140U,
        "validation scores only its independent window after warm-up");
    const double selection_fitness = trial.fitness_score;
    sovereign::strategies::StrategySweepEvaluator::evaluateHoldout(
        trial, std::span<const sovereign::OhlcvBar>(bars).subspan(80U), scoring_start, 0.0);
    check(trial.fitness_score == selection_fitness,
        "holdout evaluation does not mutate selection fitness");
    check(trial.overfit_grade.rfind("HOLDOUT_", 0U) == 0U,
        "holdout evaluation assigns an explicit grade");
    check(!trial.test_result.trades.empty()
        && std::stoull(trial.test_result.trades.front().entry_time) >= 140U,
        "holdout scoring starts after validation exits despite warm-up overlap");
    return failures == 0 ? 0 : 1;
}

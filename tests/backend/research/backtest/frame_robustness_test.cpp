#include "research/backtest/frame_backtester.hpp"

#include <cassert>
#include <cmath>
#include <filesystem>
#include <iostream>

int main() {
    const std::vector<double> returns{-0.02, 0.01, 0.03, -0.01, 0.005};
    const auto first = sovereign::FrameBacktester::runMonteCarlo(returns, 64, 0.05, 42);
    const auto repeat = sovereign::FrameBacktester::runMonteCarlo(returns, 64, 0.05, 42);
    assert(first.runs == 64 && first.sample_size == 5);
    assert(first.mean_final_return == repeat.mean_final_return);
    assert(first.median_final_return == repeat.median_final_return);
    assert(first.p05_final_return == repeat.p05_final_return);
    assert(first.p95_final_return == repeat.p95_final_return);
    assert(first.probability_of_loss == repeat.probability_of_loss);
    assert(first.mean_max_drawdown == repeat.mean_max_drawdown);
    assert(first.p95_max_drawdown == repeat.p95_max_drawdown);
    assert(first.p05_final_return <= first.median_final_return);
    assert(first.median_final_return <= first.p95_final_return);
    assert(first.probability_of_loss >= 0.0 && first.probability_of_loss <= 1.0);
    assert(sovereign::FrameBacktester::runMonteCarlo({}, 64, 0.05).runs == 0);

    sovereign::FrameBacktestConfig config;
    const auto fixture = std::filesystem::path(SOVEREIGN_REPO_ROOT)
        / "tests" / "fixtures" / "catalog" / "options_smile_5m.json";
    const auto rows = sovereign::FrameBacktester::parseFrameFile(fixture.string(), config);
    assert(rows.size() == 50);
    config.walk_forward_folds = 3;
    config.horizon = 2;
    const auto folds = sovereign::FrameBacktester::runWalkForward(rows, config);
    assert(folds.ok && folds.folds_run == 3);
    double sum = 0.0;
    for (std::size_t i = 0; i < folds.folds.size(); ++i) {
        const auto& fold = folds.folds[i];
        assert(fold.train_bars == 12 * (i + 1));
        assert(fold.test_bars == 12);
        assert(fold.train_end < fold.test_start);
        assert(fold.test_start <= fold.test_end);
        assert(std::isfinite(fold.out_of_sample.net_return));
        if (i > 0) {
            assert(folds.folds[i - 1].test_end < fold.test_start);
        }
        sum += fold.out_of_sample.net_return;
    }
    assert(std::abs(folds.aggregate.mean_oos_return - sum / 3.0) < 1e-12);
    const auto empty = sovereign::FrameBacktester::runWalkForward({}, config);
    assert(!empty.ok && !empty.reason.empty());
    std::cout << "robustness: seeded_runs=" << first.runs
              << " disjoint_oos_folds=" << folds.folds_run << '\n';
}

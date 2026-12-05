#include "research/analytics/data_prep/label_builder.hpp"
#include "research/analytics/data_prep/lookahead_guard.hpp"

#include <cassert>
#include <cmath>
#include <iostream>
#include <vector>

int main() {
    std::vector<sovereign::OhlcvBar> bars;
    for (int i = 0; i < 5; ++i) {
        const double close = 100.0 + 10.0 * i;
        bars.push_back({"asset", "2026-01-0" + std::to_string(i + 1), "1d",
                        close - 1.0, close + 1.0, close - 2.0, close,
                        100.0, "fixture", ""});
    }

    const auto guard = sovereign::features::validateForwardWindow(bars, 2);
    assert(guard.ok && guard.checked_rows == bars.size());
    sovereign::features::LabelBuilderConfig config;
    config.horizon_bars = 2;
    config.positive_threshold = 0.15;
    config.negative_threshold = -0.15;
    const auto summary = sovereign::features::buildLabelSummary(bars, config);
    const auto frame = sovereign::features::buildLabelFrame(bars, config);
    assert(summary.rows_considered == 3 && summary.rows_labeled == 3 && summary.rows_skipped == 2);
    assert(frame.rows.size() == 3 && frame.ready_rows == 3);
    const auto returned = frame.rows.front().get("forward_return");
    const auto regime = frame.rows.front().get("label_regime");
    const auto horizon = frame.rows.front().get("label_horizon_bars");
    assert(returned && std::abs(*returned - 0.2) < 1e-12);
    assert(regime && *regime == 1.0);
    assert(horizon && *horizon == 2.0);

    config.horizon_bars = 0;
    assert(sovereign::features::buildLabelFrame(bars, config).rows.empty());
    config.horizon_bars = bars.size();
    assert(sovereign::features::buildLabelSummary(bars, config).rows_skipped == bars.size());

    auto malformed = bars;
    malformed[1].high = malformed[1].close - 1.0;
    config.horizon_bars = 2;
    assert(!sovereign::features::validateForwardWindow(malformed, 2).ok);
    assert(sovereign::features::buildLabelFrame(malformed, config).rows.empty());
    std::cout << "[DATA FLOW] bars=" << bars.size() << " labels=" << frame.rows.size()
              << " horizon=2; zero/oversized horizon and malformed OHLC rejected\n";
}

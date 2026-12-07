#include "data/storage/data_snapshot.hpp"
#include "research/backtest/backtester.hpp"

#include <algorithm>
#include <cassert>
#include <cmath>
#include <filesystem>
#include <iostream>

namespace {
void near(double actual, double expected) {
    assert(std::isfinite(actual));
    assert(std::abs(actual - expected) < 1e-10 * std::max(1.0, std::abs(expected)));
}
} // namespace

int main() {
    const auto path = std::filesystem::path(SOVEREIGN_REPO_ROOT)
        / "tests" / "fixtures" / "data" / "real_bars_btc.json";
    const auto snapshot = sovereign::loadMarketDataSnapshot(path, "BTCUSDT", "1h");
    assert(!snapshot.bars.empty());

    for (const bool dynamic : {false, true}) {
        for (const double allocation : {0.25, 1.0}) {
            sovereign::BacktestConfig config;
            config.lookback = 20;
            config.holding_period = 5;
            config.entry_threshold = 0.0;
            config.starting_equity = 1000.0;
            config.position_size_pct = allocation;
            config.fee_bps = 4.0;
            config.slippage_bps = 3.0;
            config.use_dynamic_costs = dynamic;
            config.cost_commission_bps = 11.0;
            config.cost_slippage_vol_coeff = 0.0;
            config.cost_market_impact_coeff = 0.0;

            const auto result = sovereign::Backtester::run(snapshot.bars, config);
            assert(result.summary.ok);
            assert(!result.trades.empty());
            assert(result.equity_curve.points.size() == result.trades.size() + 1);
            near(result.equity_curve.initial_equity, config.starting_equity);
            near(result.equity_curve.points.front().equity, config.starting_equity);
            const double drag = (dynamic ? 11.0 : 7.0) / 10000.0;
            double equity = config.starting_equity;
            double peak = equity;
            double drawdown = 0.0;
            double return_sum = 0.0;
            std::size_t winners = 0;
            std::size_t losers = 0;
            std::size_t count = 0;

            // Source contract: close-to-close fills, per-side drag and sequential
            // fraction-of-equity compounding; not a claim of realistic execution.
            for (std::size_t i = config.lookback;
                 i + config.holding_period < snapshot.bars.size();
                 i += config.holding_period) {
                assert(count < result.trades.size());
                const auto& entry = snapshot.bars[i];
                const auto& exit = snapshot.bars[i + config.holding_period];
                const auto& trade = result.trades[count];
                assert(trade.entry_time == entry.timestamp);
                assert(trade.exit_time == exit.timestamp);
                near(trade.entry_price, entry.close);
                near(trade.exit_price, exit.close);
                const double gross = exit.close / entry.close - 1.0;
                const double net = (exit.close * (1.0 - drag))
                    / (entry.close * (1.0 + drag)) - 1.0;
                near(trade.gross_return, gross);
                near(trade.net_return, net);
                const double contribution = allocation * net;
                equity += equity * contribution;
                peak = std::max(peak, equity);
                drawdown = std::max(drawdown, (peak - equity) / peak);
                return_sum += contribution;
                winners += contribution > 0.0;
                losers += contribution < 0.0;
                const auto& point = result.equity_curve.points[++count];
                assert(point.timestamp == exit.timestamp);
                near(point.equity, equity);
            }
            assert(count == result.trades.size());
            assert(result.summary.trades == count);
            assert(result.summary.winners == winners);
            assert(result.summary.losers == losers);
            near(result.summary.net_return, equity / config.starting_equity - 1.0);
            near(result.summary.expectancy, return_sum / count);
            near(result.summary.win_rate, static_cast<double>(winners) / count);
            near(result.summary.max_drawdown, drawdown);
            std::cout << "accounting: dynamic=" << dynamic
                      << " allocation=" << allocation << " trades=" << count
                      << " reconciled_equity=" << equity << '\n';
        }
    }
}

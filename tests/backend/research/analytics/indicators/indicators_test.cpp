#include "research/analytics/indicators/atr.hpp"
#include "research/analytics/indicators/ema.hpp"
#include "research/analytics/indicators/rsi.hpp"

#include <cmath>
#include <iostream>
#include <limits>
#include <stdexcept>

void expect(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}

int main() {
    using namespace sovereign::indicators;
    const std::vector<double> values{1, 2, 3, 4, 5};
    const auto sma = simpleMovingAverageSeries(values, 3);
    const auto ema = exponentialMovingAverageSeries(values, 3);
    expect(std::isnan(sma[1]) && sma[2] == 2 && sma[4] == 4, "SMA warmup and values");
    expect(std::isnan(ema[1]) && ema[2] == 2 && ema[4] == 4, "EMA seed and updates");
    const auto mixed = relativeStrengthIndexSeries({1, 3, 2, 4}, 2);
    expect(std::isnan(mixed[1]) && std::abs(mixed[2] - 200.0 / 3.0) < 1e-12, "RSI gains/losses");
    expect(relativeStrengthIndexSeries(values, 2).back() == 100, "Rising RSI");
    expect(relativeStrengthIndexSeries({5, 4, 3}, 2).back() == 0, "Falling RSI");
    expect(relativeStrengthIndexSeries({2, 2, 2}, 2).back() == 100, "Preserve draft flat RSI");

    std::vector<sovereign::OhlcvBar> bars(4);
    bars[0].close = 10;
    bars[1].high = 13; bars[1].low = 9; bars[1].close = 12;
    bars[2].high = 15; bars[2].low = 11; bars[2].close = 14;
    bars[3].high = 18; bars[3].low = 13; bars[3].close = 17;
    const auto atr = averageTrueRangeSeries(bars, 2);
    expect(std::isnan(atr[1]) && atr[2] == 4 && atr[3] == 4.5, "Rolling ATR and gap ranges");

    for (const auto period : {0U, 10U}) {
        expect(std::isnan(simpleMovingAverageSeries(values, period).back()), "SMA invalid/short period");
        expect(std::isnan(exponentialMovingAverageSeries(values, period).back()), "EMA invalid/short period");
        expect(std::isnan(relativeStrengthIndexSeries(values, period).back()), "RSI invalid/short period");
        expect(std::isnan(averageTrueRangeSeries(bars, period).back()), "ATR invalid/short period");
    }
    expect(simpleMovingAverageSeries({}, 2).empty(), "Empty SMA");
    expect(exponentialMovingAverageSeries({}, 2).empty(), "Empty EMA");
    expect(relativeStrengthIndexSeries({}, 2).empty(), "Empty RSI");
    expect(averageTrueRangeSeries({}, 2).empty(), "Empty ATR");
    const auto gap = simpleMovingAverageSeries({1, std::numeric_limits<double>::quiet_NaN(), 3, 4}, 2);
    expect(std::isnan(gap[2]) && gap[3] == 3.5, "SMA recovers after nonfinite window");
    std::cout << "SMA=4 EMA=4 RSI=66.6667 ATR=4.5; warmup/empty/period cases checked\n";
}

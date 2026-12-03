#include "research/analytics/ML_models/normalization.hpp"

#include <cassert>
#include <cmath>
#include <iostream>
#include <vector>

int main() {
    const std::vector<float> values{1.0f, 2.0f, 3.0f, 4.0f};
    const auto stats = sovereign::ml::summarizeNormalization(values);
    assert(stats.ok);
    assert(std::abs(stats.mean - 2.5) < 1e-12);
    assert(std::abs(stats.stddev - std::sqrt(1.25)) < 1e-12);
    const auto normalized = sovereign::ml::zScoreNormalize(values, stats);
    assert(normalized.size() == values.size());
    assert(std::abs(normalized.front() + 1.3416408f) < 1e-6f);
    assert(std::abs(normalized.back() - 1.3416408f) < 1e-6f);

    const std::vector<float> constant{7.0f, 7.0f};
    const auto constant_stats = sovereign::ml::summarizeNormalization(constant);
    assert(!constant_stats.ok && constant_stats.stddev == 0.0);
    assert(sovereign::ml::zScoreNormalize(constant, constant_stats) == constant);
    const std::vector<float> empty;
    assert(!sovereign::ml::summarizeNormalization(empty).ok);
    assert(sovereign::ml::zScoreNormalize(empty, {}).empty());
    std::cout << "[DATA FLOW] values=4 normalized=4; constant and empty input passthrough checked\n";
}

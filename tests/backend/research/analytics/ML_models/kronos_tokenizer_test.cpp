#include "research/analytics/ML_models/kronos_tokenizer.hpp"

#include <cassert>
#include <cmath>
#include <iostream>
#include <limits>
#include <vector>

int main() {
    std::vector<sovereign::OhlcvBar> bars(5);
    bars[0].open = 100.0; bars[0].close = 100.0;
    bars[1].open = 100.0; bars[1].close = 100.1;
    bars[2].open = 100.0; bars[2].close = 99.9;
    bars[3].open = 0.0; bars[3].close = 100.0;
    bars[4].open = 100.0; bars[4].close = std::numeric_limits<double>::infinity();
    sovereign::ml::KronosTokenizer tokenizer;
    const auto tokens = tokenizer.tokenize(bars);
    assert(tokens.size() == bars.size());
    assert(tokens[0] == 50);
    assert(tokens[1] == static_cast<int>(std::round(std::log(100.1 / 100.0) * 1000.0 + 50.0)));
    assert(tokens[2] == static_cast<int>(std::round(std::log(99.9 / 100.0) * 1000.0 + 50.0)));
    assert(tokens[3] == 50 && tokens[4] == 50);
    assert(tokenizer.tokenize({}).empty());

    std::vector<sovereign::OhlcvBar> extreme(2);
    extreme[0].open = 1.0; extreme[0].close = std::exp(1.0);
    extreme[1].open = 1.0; extreme[1].close = std::exp(-1.0);
    const auto clamped = tokenizer.tokenize(extreme);
    assert(clamped[0] == 99 && clamped[1] == 0);
    std::cout << "[DATA FLOW] bars=5 tokens=" << tokens.size()
              << "; valid returns, invalid midpoint, empty input, and clamp bounds checked\n";
}

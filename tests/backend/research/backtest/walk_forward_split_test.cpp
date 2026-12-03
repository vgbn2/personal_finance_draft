#include "research/backtest/walk_forward_split.hpp"

#include <cassert>
#include <iostream>

int main() {
    // Original research_contract_test split contract, without pretending the
    // remaining promotion/event/order-book dependencies have migrated.
    const sovereign::WalkForwardSplit split{
        {"2025-01-01", "2025-06-30"},
        {"2025-07-01", "2025-09-30"},
        {"2025-10-01", "2025-12-31"},
        120, 60, 60,
    };
    assert(split.valid());
    assert(split.total_bars() == 240);
    std::cout << "walk-forward: original date-range contract, total_bars=240\n";
}

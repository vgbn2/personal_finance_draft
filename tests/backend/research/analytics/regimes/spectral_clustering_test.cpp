#include "research/analytics/regimes/spectral_clustering.hpp"

#include <cassert>
#include <cmath>

int main() {
    using namespace sovereign::regime;

    assert(std::abs(rbf_kernel({0.0}, {1.0}) - std::exp(-1.0)) < 1e-12);
    assert(std::abs(calculate_mmd({{0.0}}, {{0.0}})) < 1e-12);

    AzranGhahramaniClustering clustering(2);
    const auto labels = clustering.fit_predict({{0.0}, {0.1}, {10.0}, {10.1}});
    assert(labels.size() == 4);
}

cmake_minimum_required(VERSION 3.15)
project(personal_finance LANGUAGES CXX)

add_library(finance_indicators
    backend/research/analytics/indicators/atr.cpp
    backend/research/analytics/indicators/ema.cpp
    backend/research/analytics/indicators/rsi.cpp
    backend/research/analytics/indicators/indicator_engine.cpp
    backend/research/analytics/ML_models/kalman_filter.cpp
)
target_compile_features(finance_indicators PUBLIC cxx_std_20)
target_include_directories(finance_indicators PUBLIC backend)
set_target_properties(finance_indicators PROPERTIES CXX_EXTENSIONS OFF)

add_library(finance_data
    backend/data/ingestion/validation/data_validator.cpp
    backend/data/ingestion/parsers/ohlcv_parser.cpp
    backend/data/ingestion/contracts/ingestion_adapter.cpp
)
target_compile_features(finance_data PUBLIC cxx_std_20)
target_include_directories(finance_data PUBLIC backend)
set_target_properties(finance_data PROPERTIES CXX_EXTENSIONS OFF)

add_library(finance_storage
    backend/data/storage/data_snapshot.cpp
    backend/data/storage/binary_ts_reader.cpp
    backend/data/storage/binary_ts_merger.cpp
    backend/data/storage/cryptographic/sha512.cpp
)
target_link_libraries(finance_storage PUBLIC finance_data)
set_target_properties(finance_storage PROPERTIES CXX_EXTENSIONS OFF)

add_library(finance_features
    backend/research/analytics/data_prep/technical_features.cpp
    backend/research/analytics/data_prep/lookahead_guard.cpp
    backend/research/analytics/data_prep/label_builder.cpp
    backend/research/analytics/data_prep/macro_features.cpp
    backend/research/analytics/data_prep/sentiment_features.cpp
    backend/research/analytics/ML_models/cnn_tensor_builder.cpp
    backend/research/analytics/ML_models/cnn_inference.cpp
    backend/research/analytics/ML_models/kronos_tensor_builder.cpp
    backend/research/analytics/ML_models/kronos_tokenizer.cpp
    backend/research/analytics/ML_models/model_registry.cpp
)
target_link_libraries(finance_features PUBLIC finance_indicators)
set_target_properties(finance_features PROPERTIES CXX_EXTENSIONS OFF)

add_library(finance_statistics
    backend/research/analytics/statistics/compounding.cpp
    backend/research/analytics/statistics/performance_statistics.cpp
    backend/research/analytics/statistics/correlation.cpp
)
target_compile_features(finance_statistics PUBLIC cxx_std_20)
target_include_directories(finance_statistics PUBLIC backend)
set_target_properties(finance_statistics PROPERTIES CXX_EXTENSIONS OFF)

add_library(finance_strategies
    backend/research/analytics/regimes/regime_detector.cpp
    backend/research/analytics/regimes/spectral_clustering.cpp
    backend/research/analytics/strategies/hybrid_strategy.cpp
    backend/research/analytics/strategies/spot_only.cpp
    backend/research/analytics/strategies/spot_futures_arb.cpp
    backend/research/analytics/strategies/options_trading.cpp
)
target_compile_features(finance_strategies PUBLIC cxx_std_20)
target_include_directories(finance_strategies PUBLIC backend)
set_target_properties(finance_strategies PROPERTIES CXX_EXTENSIONS OFF)

add_library(finance_costs backend/execution/risk_management/cost_model.cpp)
target_compile_features(finance_costs PUBLIC cxx_std_20)
target_include_directories(finance_costs PUBLIC backend)
set_target_properties(finance_costs PROPERTIES CXX_EXTENSIONS OFF)

add_library(finance_risk
    backend/execution/risk_management/drawdown_guard.cpp
    backend/execution/risk_management/pre_trade_risk.cpp
    backend/execution/risk_management/kelly_sizer.cpp
)
target_link_libraries(finance_risk PUBLIC finance_statistics)
set_target_properties(finance_risk PROPERTIES CXX_EXTENSIONS OFF)

add_library(finance_positions
    backend/execution/positions/pnl_calculator.cpp
    backend/execution/positions/multi_asset.cpp
    backend/execution/positions/exposure_monitor.cpp
)
target_compile_features(finance_positions PUBLIC cxx_std_20)
target_include_directories(finance_positions PUBLIC backend)
set_target_properties(finance_positions PROPERTIES CXX_EXTENSIONS OFF)

add_library(finance_simulation
    backend/execution/simulation/paper_broker.cpp
    backend/execution/simulation/live_broker_adapter.cpp
    backend/execution/simulation/rl_router.cpp
    backend/execution/simulation/simple_market.cpp
    backend/execution/simulation/twap_vwap.cpp
    backend/execution/simulation/strategy_runner.cpp
)
target_compile_features(finance_simulation PUBLIC cxx_std_20)
target_include_directories(finance_simulation PUBLIC backend)
set_target_properties(finance_simulation PROPERTIES CXX_EXTENSIONS OFF)

add_library(finance_backtest
    backend/research/backtest/backtester.cpp
    backend/research/backtest/frame_backtester.cpp
)
target_link_libraries(finance_backtest PUBLIC finance_indicators finance_statistics finance_costs finance_storage)
set_target_properties(finance_backtest PROPERTIES CXX_EXTENSIONS OFF)

target_sources(finance_strategies PRIVATE backend/research/analytics/strategies/strategy_sweep_evaluator.cpp)
target_link_libraries(finance_strategies PUBLIC finance_backtest)

add_library(finance_optimization
    backend/research/optimization/grid_optimizer.cpp
    backend/research/optimization/global_sweep_optimizer.cpp
)
target_link_libraries(finance_optimization PUBLIC finance_backtest finance_strategies finance_storage)
set_target_properties(finance_optimization PROPERTIES CXX_EXTENSIONS OFF)

find_package(OpenMP QUIET)
if(OpenMP_CXX_FOUND)
    foreach(target IN ITEMS finance_backtest finance_optimization)
        target_link_libraries(${target} PUBLIC OpenMP::OpenMP_CXX)
    endforeach()
endif()

add_executable(finance-indicators backend/research/analytics/main.cpp)
target_link_libraries(finance-indicators PRIVATE finance_indicators)

add_executable(sovereign_wealth
    backend/services/native/main.cpp
    backend/research/analytics/ML_models/onnx_model.cpp
)
target_link_libraries(sovereign_wealth PRIVATE
    finance_indicators
    finance_statistics
    finance_storage
    finance_risk
    finance_positions
    finance_optimization
)
set_target_properties(sovereign_wealth PROPERTIES CXX_EXTENSIONS OFF)

include(CTest)
if(BUILD_TESTING)
    if(MSVC)
        add_compile_options(/UNDEBUG)
    else()
        add_compile_options(-UNDEBUG)
    endif()
    add_executable(indicators_test tests/backend/research/analytics/indicators/indicators_test.cpp)
    target_link_libraries(indicators_test PRIVATE finance_indicators)
    add_test(NAME indicators COMMAND indicators_test)
    add_executable(indicator_frame_test tests/backend/research/analytics/indicators/indicator_engine_test.cpp)
    target_link_libraries(indicator_frame_test PRIVATE finance_indicators)
    add_test(NAME indicator_frame COMMAND indicator_frame_test)
    add_executable(data_contract_test tests/backend/data/ingestion/validation/phase2_data_contract_test.cpp)
    target_link_libraries(data_contract_test PRIVATE finance_data)
    target_compile_definitions(data_contract_test PRIVATE SOVEREIGN_REPO_ROOT="${CMAKE_CURRENT_SOURCE_DIR}")
    add_test(NAME data_contract COMMAND data_contract_test)
    add_executable(parser_position_sizer_test tests/backend/data/ingestion/parsers/parser_position_sizer_test.cpp)
    target_link_libraries(parser_position_sizer_test PRIVATE finance_data)
    add_test(NAME parser_position_sizer COMMAND parser_position_sizer_test)
    add_executable(research_contract_test tests/backend/research/contracts/research_contract_test.cpp)
    target_link_libraries(research_contract_test PRIVATE finance_strategies)
    add_test(NAME research_contract COMMAND research_contract_test)
    add_executable(ingestion_contract_test tests/backend/data/ingestion/contracts/ingestion_contract_test.cpp)
    target_link_libraries(ingestion_contract_test PRIVATE finance_data)
    target_compile_definitions(ingestion_contract_test PRIVATE SOVEREIGN_REPO_ROOT="${CMAKE_CURRENT_SOURCE_DIR}")
    add_test(NAME ingestion_contract COMMAND ingestion_contract_test)
    foreach(test IN ITEMS technical_features label_builder macro_features feature_pipeline tensor_builder cnn_inference normalization kronos_tokenizer model_registry)
        if(test STREQUAL "technical_features" OR test STREQUAL "label_builder" OR test STREQUAL "macro_features" OR test STREQUAL "feature_pipeline")
            set(test_directory data_prep)
        else()
            set(test_directory ML_models)
        endif()
        add_executable(${test}_test tests/backend/research/analytics/${test_directory}/${test}_test.cpp)
        target_link_libraries(${test}_test PRIVATE finance_features)
        add_test(NAME ${test} COMMAND ${test}_test)
    endforeach()
    foreach(test IN ITEMS stats correlation phase1_compounding)
        add_executable(${test}_test tests/backend/research/analytics/statistics/${test}_test.cpp)
        target_link_libraries(${test}_test PRIVATE finance_statistics)
        add_test(NAME ${test} COMMAND ${test}_test)
    endforeach()
    foreach(test IN ITEMS data_snapshot binary_ts_reader binary_ts_merger)
        add_executable(${test}_test tests/backend/data/storage/${test}_test.cpp)
        target_link_libraries(${test}_test PRIVATE finance_storage)
        add_test(NAME ${test} COMMAND ${test}_test)
    endforeach()
    add_executable(cnn_tensor_builder_test tests/backend/research/analytics/ML_models/cnn_tensor_builder_test.cpp)
    target_link_libraries(cnn_tensor_builder_test PRIVATE finance_features finance_storage)
    target_compile_definitions(cnn_tensor_builder_test PRIVATE SOVEREIGN_REPO_ROOT="${CMAKE_CURRENT_SOURCE_DIR}")
    add_test(NAME cnn_tensor_builder COMMAND cnn_tensor_builder_test)
    foreach(test IN ITEMS regime spectral_clustering)
        add_executable(${test}_test tests/backend/research/analytics/regimes/${test}_test.cpp)
        target_link_libraries(${test}_test PRIVATE finance_strategies)
        add_test(NAME ${test} COMMAND ${test}_test)
    endforeach()
    add_executable(regime_strategy_test tests/backend/research/analytics/strategies/regime_strategy_test.cpp)
    target_link_libraries(regime_strategy_test PRIVATE finance_strategies)
    add_test(NAME regime_strategy COMMAND regime_strategy_test)
    add_executable(strategy_sweep_evaluator_test tests/backend/research/analytics/strategies/strategy_sweep_evaluator_test.cpp)
    target_link_libraries(strategy_sweep_evaluator_test PRIVATE finance_strategies)
    add_test(NAME strategy_sweep_evaluator COMMAND strategy_sweep_evaluator_test)
    add_executable(backtest_test tests/backend/research/backtest/backtest_test.cpp)
    target_link_libraries(backtest_test PRIVATE finance_backtest finance_storage)
    target_compile_definitions(backtest_test PRIVATE SOVEREIGN_REPO_ROOT="${CMAKE_CURRENT_SOURCE_DIR}")
    add_test(NAME backtest COMMAND backtest_test)
    add_executable(backtester_accounting_test tests/backend/research/backtest/backtester_accounting_test.cpp)
    target_link_libraries(backtester_accounting_test PRIVATE finance_backtest finance_storage)
    target_compile_definitions(backtester_accounting_test PRIVATE SOVEREIGN_REPO_ROOT="${CMAKE_CURRENT_SOURCE_DIR}")
    add_test(NAME backtester_accounting COMMAND backtester_accounting_test)
    add_executable(frame_backtester_test tests/backend/research/backtest/frame_backtester_test.cpp)
    target_link_libraries(frame_backtester_test PRIVATE finance_backtest)
    target_compile_definitions(frame_backtester_test PRIVATE SOVEREIGN_REPO_ROOT="${CMAKE_CURRENT_SOURCE_DIR}")
    add_test(NAME frame_backtester COMMAND frame_backtester_test)
    add_executable(frame_robustness_test tests/backend/research/backtest/frame_robustness_test.cpp)
    target_link_libraries(frame_robustness_test PRIVATE finance_backtest)
    target_compile_definitions(frame_robustness_test PRIVATE SOVEREIGN_REPO_ROOT="${CMAKE_CURRENT_SOURCE_DIR}")
    add_test(NAME frame_robustness COMMAND frame_robustness_test)
    add_executable(walk_forward_split_test tests/backend/research/backtest/walk_forward_split_test.cpp)
    target_link_libraries(walk_forward_split_test PRIVATE finance_backtest)
    add_test(NAME walk_forward_split COMMAND walk_forward_split_test)
    foreach(test IN ITEMS grid_optimizer global_sweep_optimizer)
        add_executable(${test}_test tests/backend/research/optimization/${test}_test.cpp)
        target_link_libraries(${test}_test PRIVATE finance_optimization)
        add_test(NAME ${test} COMMAND ${test}_test)
        set_tests_properties(${test} PROPERTIES ENVIRONMENT "OMP_NUM_THREADS=2")
    endforeach()
    add_executable(cost_model_test tests/backend/execution/risk_management/cost_model_test.cpp)
    target_link_libraries(cost_model_test PRIVATE finance_costs)
    add_test(NAME cost_model COMMAND cost_model_test)
    foreach(test IN ITEMS risk position_sizing)
        add_executable(${test}_test tests/backend/execution/risk_management/${test}_test.cpp)
        target_link_libraries(${test}_test PRIVATE finance_risk)
        add_test(NAME ${test} COMMAND ${test}_test)
    endforeach()
    foreach(test IN ITEMS portfolio portfolio_risk weight_normalizer)
        add_executable(${test}_test tests/backend/execution/positions/${test}_test.cpp)
        target_link_libraries(${test}_test PRIVATE finance_positions finance_risk)
        add_test(NAME ${test} COMMAND ${test}_test)
    endforeach()
    foreach(test IN ITEMS execution kill_switch crypto_replay_runner)
        add_executable(${test}_test tests/backend/execution/simulation/${test}_test.cpp)
        target_link_libraries(${test}_test PRIVATE finance_simulation)
        add_test(NAME ${test} COMMAND ${test}_test)
    endforeach()
    add_executable(quote_feed_interface_test tests/backend/data/feeds/quote_feed_interface_test.cpp)
    target_link_libraries(quote_feed_interface_test PRIVATE finance_storage)
    target_compile_definitions(quote_feed_interface_test PRIVATE SOVEREIGN_REPO_ROOT="${CMAKE_CURRENT_SOURCE_DIR}")
    add_test(NAME quote_feed_interface COMMAND quote_feed_interface_test)
endif()

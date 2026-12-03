BUILD_DIR ?= builds

.PHONY: build test typecheck
build:
	cmake -S . -B $(BUILD_DIR)/native -DCMAKE_BUILD_TYPE=Debug
	cmake --build $(BUILD_DIR)/native --parallel 2
	npm run build:ts

typecheck:
	npm run typecheck

test: build
	ctest --test-dir $(BUILD_DIR)/native --output-on-failure
	FINANCE_NATIVE_PATH=$(BUILD_DIR)/native/finance-indicators npm run test:ts

.PHONY: build test typecheck
build:
	cmake -S backend/cpp_core -B build/core-test
	cmake --build build/core-test -j$$(nproc)

test: build
	ctest --test-dir build/core-test --output-on-failure

typecheck:
	npm run typecheck

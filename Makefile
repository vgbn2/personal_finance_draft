# Root Makefile for Sovereign Finance

.PHONY: all clean test build-core

all: build-core

build-core:
	cmake -S . -B build
	cmake --build build

test: build-core
	ctest --test-dir build/backend/cpp_core --output-on-failure --no-tests=error

clean:
	cmake -E remove_directory build

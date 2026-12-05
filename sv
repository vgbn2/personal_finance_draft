#!/usr/bin/env bash
exec node --no-deprecation "$(dirname "$0")/frontend/cli/main.ts" "$@"

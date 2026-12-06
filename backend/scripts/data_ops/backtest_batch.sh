#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"

if (($#)); then
  node "$repo_root/frontend/cli/sovereign_cli.ts" backtest "$@"
else
  node "$repo_root/frontend/cli/sovereign_cli.ts" backtest --help
fi

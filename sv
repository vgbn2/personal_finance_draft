#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"

case "${1:-}" in
  --version|-v)
    node -e "process.stdout.write('v' + require(process.argv[1]).version + '\n')" "${ROOT_DIR}/package.json"
    exit $?
    ;;
  update)
    shift
    exec node --no-deprecation "${ROOT_DIR}/tools/operational/update_system.js" "$@"
    ;;
esac

exec node --no-deprecation "${ROOT_DIR}/frontend/cli-tui/sovereign_cli.js" "$@"

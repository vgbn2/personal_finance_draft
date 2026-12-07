#!/usr/bin/env bash
set -euo pipefail

echo "--- Starting Sovereign Local Suite (Linux/Ubuntu Universal) ---"

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${script_dir}"

mkdir -p logs

NODE_BIN="${SOVEREIGN_NODE_BIN:-$(command -v node || true)}"
if [[ -z "${NODE_BIN}" || ! -x "${NODE_BIN}" ]]; then
  echo "Error: Node.js executable not found in PATH." >&2
  exit 1
fi

PORT="${PORT:-8787}"

# Non-destructive port availability check (no destructive fuser -k)
if command -v nc >/dev/null 2>&1; then
  if nc -z 127.0.0.1 "${PORT}" 2>/dev/null; then
    echo "Warning: Port ${PORT} appears to be in use. Please verify no conflicting service is running." >&2
  fi
fi

# 1. Start Data Ingestor (CLI backfill daemon)
echo "[1/2] Starting Data Ingestor (CLI backfill daemon)..."
"${NODE_BIN}" frontend/cli/main.ts backfill-daemon --interval-secs 1800 > logs/ingestor.log 2>&1 &
INGESTOR_PID=$!

# 2. Start Web API & Dashboard
echo "[2/2] Starting Web API & Dashboard..."
"${NODE_BIN}" backend/api/app.ts > logs/dashboard.log 2>&1 &
DASHBOARD_PID=$!

echo "All systems launched in the background."
echo "PIDs: Ingestor (${INGESTOR_PID}), Dashboard (${DASHBOARD_PID})"
echo "Logs are written to logs/ingestor.log and logs/dashboard.log"
echo "Dashboard is available at: http://localhost:${PORT}"
echo "Press Ctrl+C to stop all services."

cleanup() {
  echo -e "\nStopping background processes..."
  kill "${INGESTOR_PID}" "${DASHBOARD_PID}" 2>/dev/null || true
  exit 0
}
trap cleanup SIGINT SIGTERM

wait

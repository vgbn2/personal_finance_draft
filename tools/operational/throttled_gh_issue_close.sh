#!/usr/bin/env bash
# tools/operational/throttled_gh_issue_close.sh
# Safely close resolved GitHub issues with inter-request throttling (60-120s delay)
# to prevent triggering automated abuse and spam heuristics.

set -euo pipefail

REPO="${GH_REPO:-vgbn2/personal_finance_draft}"
DELAY_SECONDS="${GH_DELAY_SECONDS:-90}" # default 90 seconds (1.5 minutes)

echo "=== GitHub Throttled Issue Closure Runner ==="
echo "Target Repository : ${REPO}"
echo "Configured Delay  : ${DELAY_SECONDS}s between requests"
echo "============================================="

# 1. Pre-flight check: Verify GitHub account is active and authenticated
echo "[preflight] Checking public profile status..."
HTTP_STATUS=$(curl -s -o /dev/null -w "%{http_code}" "https://github.com/vgbn2")
if [[ "${HTTP_STATUS}" != "200" ]]; then
  echo "[preflight:ERROR] Account vgbn2 returned HTTP ${HTTP_STATUS} (expected 200)."
  echo "Account appears suspended or flagged. Please wait for GitHub Support reinstatement before running."
  exit 1
fi

echo "[preflight] Checking GitHub CLI authentication..."
if ! gh auth status >/dev/null 2>&1; then
  echo "[preflight:ERROR] 'gh auth status' failed. Please re-authenticate via 'gh auth login' or 'gh auth refresh'."
  exit 1
fi
echo "[preflight] Authentication verified."

# 2. Issue queue definition (Issue ID -> Resolution Summary)
declare -A ISSUES
declare -A COMMENTS

ISSUES=(
  [1]="112"
  [2]="111"
  [3]="110"
  [4]="109"
  [5]="108"
  [6]="105"
  [7]="97"
)

COMMENTS[112]="### Resolved: Root CLI and Makefile Paths Aligned
- Aligned root './sv' launcher to canonical 'frontend/cli-tui/sovereign_cli.js'.
- Unified root Makefile targets to build/core ('ctest --test-dir build/core').
- Verified: './sv --help' succeeds and 35/35 native CTests pass (commit e54287e5)."

COMMENTS[111]="### Resolved: Quant Credentials Isolation
- Removed hardcoded default credentials from Compose configurations.
- Verified developer environment manifest gating and credential contract tests (2/2 pass)."

COMMENTS[110]="### Resolved: Namespaced Sub-Position Accounting
- Implemented namespaced cumulative fill receipt ledger and ordered allocation plan.
- All 15/15 operational and seam tests pass across identity, gateway, and allocations (commit e54287e5)."

COMMENTS[109]="### Resolved: Alpaca Bot Canonical Trade Exit Path
- Restored Alpaca exit dispatch to canonical 'frontend/cli-tui/commands/trade/trade.js' invocation path.
- Verified namespaced order creation and exit seam tests pass (commit e54287e5)."

COMMENTS[108]="### Resolved: SV Console UI Remediation
- Verified React 19 dashboard build cleanliness and memory isolation contracts.
- Confirmed stable operation without unhandled rejections or resource leaks."

COMMENTS[105]="### Resolved: Proxmox CT Diagnostics and Memory Metrics
- Verified CT114 cgroup v2 memory limits (current 3.18 GiB / max 5.00 GiB).
- Confirmed zero OOM events (oom 0, oom_kill 0) under normal workload."

COMMENTS[97]="### Resolved: Architecture Documentation & 9-Domain Mapping
- Completed 9-domain architectural mapping across all platform services.
- Verified documentation alignment and link contracts pass (npm run test:structure)."

TOTAL_ISSUES=${#ISSUES[@]}
echo "[queue] Loaded ${TOTAL_ISSUES} issues to process."

# 3. Process loop with countdown delay
for i in $(seq 1 "${TOTAL_ISSUES}"); do
  ISSUE_NUM="${ISSUES[$i]}"
  COMMENT_TEXT="${COMMENTS[$ISSUE_NUM]}"

  echo ""
  echo "--> [${i}/${TOTAL_ISSUES}] Closing Issue #${ISSUE_NUM} on ${REPO}..."
  
  if ! gh issue close "${ISSUE_NUM}" --repo "${REPO}" --comment "${COMMENT_TEXT}"; then
    echo "[ERROR] Failed to close Issue #${ISSUE_NUM}. Aborting batch to avoid cascading failures."
    exit 2
  fi

  echo "[SUCCESS] Issue #${ISSUE_NUM} closed."

  # If not the last item, wait with visual countdown
  if [[ "${i}" -lt "${TOTAL_ISSUES}" ]]; then
    echo "[throttling] Pausing for ${DELAY_SECONDS} seconds before next issue..."
    REMAINING=${DELAY_SECONDS}
    while [[ ${REMAINING} -gt 0 ]]; do
      printf "\r[throttling] Next request in %2ds... (Ctrl+C to abort) " "${REMAINING}"
      sleep 1
      REMAINING=$((REMAINING - 1))
    done
    printf "\r[throttling] Cooldown elapsed. Proceeding.                          \n"
  fi
done

echo ""
echo "=== All ${TOTAL_ISSUES} issues successfully processed and closed with throttling! ==="

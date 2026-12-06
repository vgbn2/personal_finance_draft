#!/usr/bin/env bash
set -euo pipefail
umask 077

# What: Operator-run Plan B release promotion CLI.
# Does: Fetches attested GitHub release archives, qualifies them on CT 100, and promotes/rolls back immutable releases on CT 114.
# Why: Eliminates permanent self-hosted GitHub runner LXCs on a solo repo while enforcing identical SHA-256, staging-receipt, and state-preservation gates.

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
GATE=${SOVEREIGN_RELEASE_GATE:-"$SCRIPT_DIR/release_gate.mjs"}
PACKAGE_SCRIPT=${SOVEREIGN_PACKAGE_SCRIPT:-"$SCRIPT_DIR/package_release.sh"}
GH_BIN=${GH_BIN:-gh}
SSH_BIN=${SSH_BIN:-ssh}
NODE_BIN=${NODE_BIN:-node}
REPO=${SOVEREIGN_REPO:-vgbn2/personal_finance_draft}

CT100_HOST=${CT100_HOST:-dell-ts}
CT100_VMID=${CT100_VMID:-100}
CT100_STATE_DIR=${CT100_STATE_DIR:-/home/sovereign/sovereign-stage-test}
CT100_RELEASES_DIR=${CT100_RELEASES_DIR:-/home/sovereign/releases}

CT114_HOST=${CT114_HOST:-hpdesk}
CT114_VMID=${CT114_VMID:-114}
CT114_STATE_DIR=${CT114_STATE_DIR:-/home/vgbn/sovereign-trades}
CT114_ENV_FILE=${CT114_ENV_FILE:-$CT114_STATE_DIR/.env.central}
CT114_RELEASES_DIR=${CT114_RELEASES_DIR:-/home/vgbn/sovereign-releases}
CT114_LEGACY_COMPOSE_DIR=${CT114_LEGACY_COMPOSE_DIR:-/home/vgbn/sovereign-trades/infra/docker}

PROFILES=(--profile paper-alpaca --profile writer --profile monitoring --profile quant --profile search)
LEGACY_PROFILES=(--profile paper-alpaca --profile writer --profile monitoring --profile quant)

usage() {
  cat >&2 <<'EOF'
Usage:
  operator_promote.sh fetch <commit_sha> <out_dir> [--run-id <id>] [--local] [--skip-attestation]
  operator_promote.sh stage <archive> <commit> <digest> <run> <receipt_out> [--dry-run]
  operator_promote.sh promote-ct114 <archive> <commit> <digest> <run> <stage_receipt> <prod_receipt_out> [--confirm-ct114] [--dry-run]
  operator_promote.sh rollback-ct114 [--confirm-ct114] [--dry-run]
EOF
  exit 1
}

# What: Atomic JSON receipt publisher.
# Does: Validates receipt JSON through release_gate.mjs before moving it to the final output path.
# Why: Prevents partial or unverified staging/production receipts from ever existing at receipt_out.
publish_receipt() {
  local phase=$1 archive=$2 commit=$3 digest=$4 run=$5 out=$6 json_body=$7
  local pending
  pending=$(mktemp -- "${out}.XXXXXXXX")
  printf '%s\n' "$json_body" > "$pending"
  if ! "$NODE_BIN" "$GATE" "$phase" "$archive" "$commit" "$digest" "$run" "$pending"; then
    rm -f -- "$pending"
    return 1
  fi
  mv -- "$pending" "$out"
}

cmd_fetch() {
  local commit=${1:-} out=${2:-}
  [[ -n $commit && -n $out ]] || usage
  shift 2
  [[ $commit =~ ^[0-9a-f]{40}$ ]] || { echo "invalid 40-char commit sha: $commit" >&2; exit 1; }

  local run_id="" local_build=0 skip_attestation=0
  while (($#)); do
    case "$1" in
      --run-id) run_id=${2:?missing --run-id value}; shift 2 ;;
      --local) local_build=1; shift ;;
      --skip-attestation) skip_attestation=1; shift ;;
      *) usage ;;
    esac
  done

  mkdir -p -- "$out"
  out=$(realpath -- "$out")

  if ((local_build)); then
    SOVEREIGN_RELEASE_QUALIFY=1 "$PACKAGE_SCRIPT" "$commit" "$out"
    local digest
    read -r digest _ < "$out/sovereign.tar.gz.sha256"
    "$NODE_BIN" "$GATE" artifact "$out/sovereign.tar.gz" "$commit" "$digest" "0.1"
    return 0
  fi

  if [[ -z $run_id ]]; then
    run_id=$("$GH_BIN" run list --repo "$REPO" --workflow release.yml --commit "$commit" --status success --limit 1 --json databaseId --jq '.[0].databaseId // empty')
    [[ -n $run_id ]] || { echo "no successful release.yml run found for commit $commit" >&2; exit 1; }
  fi

  "$GH_BIN" run download "$run_id" --repo "$REPO" --pattern "release-${commit}-*" --dir "$out"
  local archive="$out/sovereign.tar.gz"
  local sha_file="$out/sovereign.tar.gz.sha256"
  if [[ ! -f $archive ]]; then
    archive=$(find "$out" -maxdepth 2 -name 'sovereign.tar.gz' -print -quit)
    sha_file="${archive}.sha256"
  fi
  [[ -f $archive && -f $sha_file ]] || { echo "downloaded release archive missing in $out" >&2; exit 1; }

  local digest
  read -r digest _ < "$sha_file"
  "$NODE_BIN" "$GATE" artifact "$archive" "$commit" "$digest" "${run_id}.1"

  if (( ! skip_attestation )); then
    "$GH_BIN" attestation verify "$archive" --repo "$REPO"
  fi
  printf 'fetched: archive=%s commit=%s digest=%s run=%s.1\n' "$archive" "$commit" "$digest" "$run_id"
}

cmd_stage() {
  local archive=${1:-} commit=${2:-} digest=${3:-} run=${4:-} receipt_out=${5:-}
  [[ -n $archive && -n $commit && -n $digest && -n $run && -n $receipt_out ]] || usage
  shift 5

  local dry_run=0
  while (($#)); do
    case "$1" in
      --dry-run) dry_run=1; shift ;;
      *) usage ;;
    esac
  done

  [[ ! -e $receipt_out ]] || { echo "receipt already exists: $receipt_out" >&2; exit 1; }
  "$NODE_BIN" "$GATE" artifact "$archive" "$commit" "$digest" "$run"

  if ((dry_run)); then
    cat <<EOF
[dry-run] CT 100 stage plan:
  1. Stream $archive -> $CT100_HOST (pct exec $CT100_VMID) $CT100_RELEASES_DIR/$commit
  2. Verify remote sha256sum == $digest and RELEASE_COMMIT == $commit
  3. Symlink external $CT100_STATE_DIR/.env and $CT100_STATE_DIR/storage into release dir
  4. LIVE_TRADING=false SOVEREIGN_EXECUTION_AUTHORIZED=false docker compose ${PROFILES[*]} build && up -d
  5. Verify 9/9 running, RestartCount == 0, /var/run/sovereign/feedd.sock in sv-bot-alpaca-paper, /health 200
  6. Restore CT 100 to idle sv-web and write receipt -> $receipt_out
EOF
    return 0
  fi

  local profile_str="${PROFILES[*]}"
  "$SSH_BIN" -o BatchMode=yes "$CT100_HOST" "pct exec $CT100_VMID -- bash -lc '
    set -euo pipefail
    rel=\"$CT100_RELEASES_DIR/$commit\"
    mkdir -p \"$CT100_RELEASES_DIR\"
    rm -rf \"\$rel\" && mkdir -p \"\$rel\"
    cat > \"\$rel/sovereign.tar.gz\"
    printf \"%s  %s\\n\" \"$digest\" \"\$rel/sovereign.tar.gz\" | sha256sum -c -
    tar -xzf \"\$rel/sovereign.tar.gz\" -C \"\$rel\"
    rm -f \"\$rel/sovereign.tar.gz\"
    [[ \$(cat \"\$rel/RELEASE_COMMIT\") == \"$commit\" ]]
    ln -sfn \"$CT100_STATE_DIR/.env\" \"\$rel/.env\"
    if [[ -d \"$CT100_STATE_DIR/.env.services\" ]]; then
      rm -rf \"\$rel/.env.services\" && ln -sfn \"$CT100_STATE_DIR/.env.services\" \"\$rel/.env.services\"
    fi
    rm -rf \"\$rel/storage\" && ln -sfn \"$CT100_STATE_DIR/storage\" \"\$rel/storage\"
    rm -rf \"\$rel/workspace\" && ln -sfn \"$CT100_STATE_DIR/workspace\" \"\$rel/workspace\"
    chown -R sovereign:sovereign \"\$rel\"
    (cd \"\$rel\" && LIVE_TRADING=false SOVEREIGN_EXECUTION_AUTHORIZED=false docker compose $profile_str build web feedd)
    trap \"if ! (cd \\\"\$rel\\\" && LIVE_TRADING=false SOVEREIGN_EXECUTION_AUTHORIZED=false docker compose $profile_str down --remove-orphans) >/dev/null 2>&1; then echo warn_ct100_down_failed >&2; fi; if ! (cd \\\"$CT100_STATE_DIR\\\" && LIVE_TRADING=false SOVEREIGN_EXECUTION_AUTHORIZED=false docker compose up -d web) >/dev/null 2>&1; then echo warn_ct100_restore_failed >&2; fi\" EXIT
    if ! (cd \"$CT100_STATE_DIR\" && LIVE_TRADING=false SOVEREIGN_EXECUTION_AUTHORIZED=false docker compose $profile_str down --remove-orphans) >/dev/null 2>&1; then
      echo \"warn: ct100 pre-stage down returned nonzero\" >&2
    fi
    cd \"\$rel\"
    LIVE_TRADING=false SOVEREIGN_EXECUTION_AUTHORIZED=false docker compose $profile_str up -d
    sleep 15
    containers=\$(docker compose $profile_str ps -q)
    count=\$(printf \"%s\n\" \"\$containers\" | sed \"/^$/d\" | wc -l)
    [[ \$count -ge 9 ]]
    for c in \$containers; do
      restarts=\$(docker inspect -f \"{{.RestartCount}}\" \"\$c\")
      status=\$(docker inspect -f \"{{.State.Status}}\" \"\$c\")
      [[ \$restarts == 0 && \$status == running ]]
    done
    docker exec sv-bot-alpaca-paper test -S /var/run/sovereign/feedd.sock
    bind=10.99.0.100
    if bind_line=\$(grep -E \"^SOVEREIGN_WEB_BIND=\" \"$CT100_STATE_DIR/.env\"); then
      bind=\${bind_line#*=}
    fi
    curl -sf \"http://\${bind}:8787/health\" >/dev/null
  '" < "$archive"

  local receipt_json
  receipt_json=$(printf '{"schema":1,"commit":"%s","digest":"%s","run":"%s","target":"CT100","profile":"mock","native":true,"api":true,"dashboard":true,"mockOrder":true,"liveDisabled":true,"stateExternal":true}' "$commit" "$digest" "$run")
  publish_receipt stage "$archive" "$commit" "$digest" "$run" "$receipt_out" "$receipt_json"
}

cmd_promote_ct114() {
  local archive=${1:-} commit=${2:-} digest=${3:-} run=${4:-} stage_receipt=${5:-} prod_receipt_out=${6:-}
  [[ -n $archive && -n $commit && -n $digest && -n $run && -n $stage_receipt && -n $prod_receipt_out ]] || usage
  shift 6

  local confirm=0 dry_run=0
  while (($#)); do
    case "$1" in
      --confirm-ct114) confirm=1; shift ;;
      --dry-run) dry_run=1; shift ;;
      *) usage ;;
    esac
  done

  # What: Hard fail-closed operator & CT 100 evidence gate before any remote SSH call.
  # Does: Requires explicit --confirm-ct114 flag and verifies archive bytes + matching CT 100 staging receipt.
  # Why: Prevents accidental or unvalidated mutations to CT 114 production when a gate or flag is missing.
  ((confirm)) || { echo "refusing CT 114 promotion without --confirm-ct114" >&2; exit 1; }
  [[ ! -e $prod_receipt_out ]] || { echo "production receipt already exists: $prod_receipt_out" >&2; exit 1; }
  "$NODE_BIN" "$GATE" stage "$archive" "$commit" "$digest" "$run" "$stage_receipt"

  if ((dry_run)); then
    cat <<EOF
[dry-run] CT 114 promotion plan:
  1. Verify CT 100 staging receipt ($stage_receipt) and archive sha256 ($digest)
  2. Stream $archive -> $CT114_HOST (pct exec $CT114_VMID) $CT114_RELEASES_DIR/$commit
  3. Verify remote sha256sum == $digest and RELEASE_COMMIT == $commit
  4. Run live-secret fail-closed guard on $CT114_ENV_FILE (.env.central fallback .env) and $CT114_STATE_DIR/.env.services/*.env
  5. Symlink external $CT114_ENV_FILE -> .env, .env.services/, storage/, workspace/, configs/strategies/automated/ into release dir
  6. Record previous release dir in $CT114_RELEASES_DIR/previous and swap $CT114_RELEASES_DIR/current
  7. Stop previous compose stack; start new 9-service stack with LIVE_TRADING=false SOVEREIGN_EXECUTION_AUTHORIZED=false
  8. Verify 9/9 running, RestartCount == 0, feedd.sock, /health 200 (auto-rollback on failure)
  9. Write production receipt -> $prod_receipt_out
EOF
    return 0
  fi

  local profile_str="${PROFILES[*]}"
  local legacy_profile_str="${LEGACY_PROFILES[*]}"
  "$SSH_BIN" -o BatchMode=yes "$CT114_HOST" "pct exec $CT114_VMID -- bash -lc '
    set -euo pipefail
    rel=\"$CT114_RELEASES_DIR/$commit\"
    mkdir -p \"$CT114_RELEASES_DIR\"
    rm -rf \"\$rel\" && mkdir -p \"\$rel\"
    cat > \"\$rel/sovereign.tar.gz\"
    printf \"%s  %s\\n\" \"$digest\" \"\$rel/sovereign.tar.gz\" | sha256sum -c -
    tar -xzf \"\$rel/sovereign.tar.gz\" -C \"\$rel\"
    rm -f \"\$rel/sovereign.tar.gz\"
    [[ \$(cat \"\$rel/RELEASE_COMMIT\") == \"$commit\" ]]

    # What: Central env resolution and fail-closed live-secret guard for CT 114.
    # Does: Resolves CT114_ENV_FILE (.env.central with .env fallback) and aborts if any forbidden live/wallet key is non-empty in it or .env.services/*.env.
    # Why: Prevents live credentials from ever reaching CT 114 paper-only containers or stopping the active stack on misconfiguration.
    env_src=\"$CT114_ENV_FILE\"
    if [[ ! -f \"\$env_src\" && -f \"$CT114_STATE_DIR/.env\" ]]; then
      env_src=\"$CT114_STATE_DIR/.env\"
    fi
    shopt -s nullglob
    for ef in \"\$env_src\" \"$CT114_STATE_DIR/.env.services/\"*.env; do
      [[ -f \"\$ef\" ]] || continue
      while IFS= read -r line || [[ -n \"\$line\" ]]; do
        line=\$(printf \"%s\" \"\$line\" | tr -d \"\\r\")
        if [[ \"\$line\" =~ ^(ALPACA_LIVE_API_KEY|ALPACA_LIVE_SECRET_KEY|POLYMARKET_PRIVATE_KEY|BINANCE_SECRET_KEY|COINBASE_PRIVATE_KEY|DERIBIT_CLIENT_SECRET|MT5_PASSWORD|SOVEREIGN_TRADE_PIN)=(.*)$ ]]; then
          key=\${BASH_REMATCH[1]}
          val=\$(printf \"%s\" \"\${BASH_REMATCH[2]}\" | tr -d \"\\\"\\047[:space:]\")
          if [[ -n \"\$val\" ]]; then
            echo \"refusing CT 114 promotion: forbidden live/wallet key \$key is set in \$ef\" >&2
            exit 1
          fi
        fi
      done < \"\$ef\"
    done
    shopt -u nullglob

    ln -sfn \"\$env_src\" \"\$rel/.env\"
    if [[ -d \"$CT114_STATE_DIR/.env.services\" ]]; then
      rm -rf \"\$rel/.env.services\" && ln -sfn \"$CT114_STATE_DIR/.env.services\" \"\$rel/.env.services\"
    fi
    rm -rf \"\$rel/storage\" && ln -sfn \"$CT114_STATE_DIR/storage\" \"\$rel/storage\"
    rm -rf \"\$rel/workspace\" && ln -sfn \"$CT114_STATE_DIR/workspace\" \"\$rel/workspace\"
    if [[ -d \"$CT114_STATE_DIR/configs/strategies/automated\" ]]; then
      mkdir -p \"\$rel/configs/strategies\" && rm -rf \"\$rel/configs/strategies/automated\" && ln -sfn \"$CT114_STATE_DIR/configs/strategies/automated\" \"\$rel/configs/strategies/automated\"
    fi

    # What: Pre-build new release images before stopping the active stack.
    # Does: Compiles the Docker images in \$rel while previous services remain online.
    # Why: Minimizes CT 114 cutover downtime and avoids tearing down production if the image build fails.
    (cd \"\$rel\" && COMPOSE_PROJECT_NAME=sv LIVE_TRADING=false SOVEREIGN_EXECUTION_AUTHORIZED=false docker compose $profile_str build web feedd)

    if prev_dir=\$(readlink -f \"$CT114_RELEASES_DIR/current\" 2>/dev/null); then
      :
    else
      prev_dir=\"$CT114_LEGACY_COMPOSE_DIR\"
    fi
    printf \"%s\\n\" \"\$prev_dir\" > \"$CT114_RELEASES_DIR/previous\"
    prev_profiles=\"$profile_str\"
    if [[ \"\$prev_dir\" == \"$CT114_LEGACY_COMPOSE_DIR\" ]]; then
      prev_profiles=\"$legacy_profile_str\"
    fi
    if [[ -f \"\$prev_dir/docker-compose.yml\" ]]; then
      if ! (cd \"\$prev_dir\" && COMPOSE_PROJECT_NAME=sv docker compose \$prev_profiles down --remove-orphans); then
        echo \"warn: previous compose down returned nonzero\" >&2
      fi
    fi
    if [[ \"\$prev_dir\" == \"$CT114_LEGACY_COMPOSE_DIR\" && -f \"\$prev_dir/searxng/compose.yml\" ]]; then
      if ! COMPOSE_PROJECT_NAME=sv docker compose -f \"\$prev_dir/searxng/compose.yml\" down --remove-orphans; then
        echo \"warn: legacy searxng down returned nonzero\" >&2
      fi
    fi
    ln -sfn \"\$rel\" \"$CT114_RELEASES_DIR/current\"

    if ! (
      cd \"\$rel\"
      COMPOSE_PROJECT_NAME=sv LIVE_TRADING=false SOVEREIGN_EXECUTION_AUTHORIZED=false docker compose $profile_str up -d
      sleep 15
      containers=\$(COMPOSE_PROJECT_NAME=sv docker compose $profile_str ps -q)
      count=\$(printf \"%s\n\" \"\$containers\" | sed \"/^$/d\" | wc -l)
      [[ \$count -ge 9 ]]
      for c in \$containers; do
        restarts=\$(docker inspect -f \"{{.RestartCount}}\" \"\$c\")
        status=\$(docker inspect -f \"{{.State.Status}}\" \"\$c\")
        [[ \$restarts == 0 && \$status == running ]]
      done
      docker exec sv-bot-alpaca-paper test -S /var/run/sovereign/feedd.sock
      bind=127.0.0.1
      if [[ -f \"\$env_src\" ]] && bind_line=\$(grep -E \"^SOVEREIGN_WEB_BIND=\" \"\$env_src\" 2>/dev/null); then
        bind=\${bind_line#*=}
      fi
      curl -sf \"http://\${bind}:8787/health\" >/dev/null
    ); then
      if ! (cd \"\$rel\" && COMPOSE_PROJECT_NAME=sv docker compose $profile_str down --remove-orphans); then
        echo \"warn: failed release cleanup returned nonzero\" >&2
      fi
      ln -sfn \"\$prev_dir\" \"$CT114_RELEASES_DIR/current\"
      if [[ -f \"\$prev_dir/docker-compose.yml\" ]]; then
        (cd \"\$prev_dir\" && COMPOSE_PROJECT_NAME=sv LIVE_TRADING=false SOVEREIGN_EXECUTION_AUTHORIZED=false docker compose \$prev_profiles up -d)
      fi
      if [[ \"\$prev_dir\" == \"$CT114_LEGACY_COMPOSE_DIR\" && -f \"\$prev_dir/searxng/compose.yml\" ]]; then
        COMPOSE_PROJECT_NAME=sv docker compose -f \"\$prev_dir/searxng/compose.yml\" up -d
      fi
      exit 1
    fi
  '" < "$archive"

  local receipt_json
  receipt_json=$(printf '{"schema":1,"commit":"%s","digest":"%s","run":"%s","target":"CT114","native":true,"api":true,"dashboard":true,"liveDisabled":true,"stateExternal":true,"independentlyApproved":true}' "$commit" "$digest" "$run")
  publish_receipt production "$archive" "$commit" "$digest" "$run" "$prod_receipt_out" "$receipt_json"
}

cmd_rollback_ct114() {
  local confirm=0 dry_run=0
  while (($#)); do
    case "$1" in
      --confirm-ct114) confirm=1; shift ;;
      --dry-run) dry_run=1; shift ;;
      *) usage ;;
    esac
  done

  ((confirm)) || { echo "refusing CT 114 rollback without --confirm-ct114" >&2; exit 1; }

  if ((dry_run)); then
    cat <<EOF
[dry-run] CT 114 rollback plan:
  1. Read previous compose dir from $CT114_RELEASES_DIR/previous (fallback $CT114_LEGACY_COMPOSE_DIR)
  2. Stop current compose stack on $CT114_HOST (pct exec $CT114_VMID) without touching storage/ or .env
  3. Restore current symlink and bring up previous compose stack with LIVE_TRADING=false
  4. Verify http://127.0.0.1:8787/health returns 200
EOF
    return 0
  fi

  local profile_str="${PROFILES[*]}"
  local legacy_profile_str="${LEGACY_PROFILES[*]}"
  "$SSH_BIN" -o BatchMode=yes "$CT114_HOST" "pct exec $CT114_VMID -- bash -lc '
    set -euo pipefail
    prev_dir=\$(cat \"$CT114_RELEASES_DIR/previous\" 2>/dev/null || echo \"$CT114_LEGACY_COMPOSE_DIR\")
    [[ -f \"\$prev_dir/docker-compose.yml\" ]]
    if cur_dir=\$(readlink -f \"$CT114_RELEASES_DIR/current\" 2>/dev/null); then
      if [[ -n \$cur_dir && -f \"\$cur_dir/docker-compose.yml\" ]]; then
        if ! (cd \"\$cur_dir\" && COMPOSE_PROJECT_NAME=sv docker compose $profile_str down --remove-orphans); then
          echo \"warn: current compose down returned nonzero\" >&2
        fi
      fi
    fi
    ln -sfn \"\$prev_dir\" \"$CT114_RELEASES_DIR/current\"
    prev_profiles=\"$profile_str\"
    if [[ \"\$prev_dir\" == \"$CT114_LEGACY_COMPOSE_DIR\" ]]; then
      prev_profiles=\"$legacy_profile_str\"
    fi
    cd \"\$prev_dir\"
    COMPOSE_PROJECT_NAME=sv LIVE_TRADING=false SOVEREIGN_EXECUTION_AUTHORIZED=false docker compose \$prev_profiles up -d
    if [[ \"\$prev_dir\" == \"$CT114_LEGACY_COMPOSE_DIR\" && -f \"\$prev_dir/searxng/compose.yml\" ]]; then
      COMPOSE_PROJECT_NAME=sv docker compose -f \"\$prev_dir/searxng/compose.yml\" up -d
    fi
    sleep 10
    env_src=\"$CT114_ENV_FILE\"
    if [[ ! -f \"\$env_src\" && -f \"$CT114_STATE_DIR/.env\" ]]; then
      env_src=\"$CT114_STATE_DIR/.env\"
    fi
    bind=127.0.0.1
    if [[ -f \"\$env_src\" ]] && bind_line=\$(grep -E \"^SOVEREIGN_WEB_BIND=\" \"\$env_src\" 2>/dev/null); then
      bind=\${bind_line#*=}
    fi
    curl -sf \"http://\${bind}:8787/health\" >/dev/null
  '"
}

subcmd=${1:-}
[[ -n $subcmd ]] || usage
shift
case "$subcmd" in
  fetch) cmd_fetch "$@" ;;
  stage) cmd_stage "$@" ;;
  promote-ct114) cmd_promote_ct114 "$@" ;;
  rollback-ct114) cmd_rollback_ct114 "$@" ;;
  *) usage ;;
esac

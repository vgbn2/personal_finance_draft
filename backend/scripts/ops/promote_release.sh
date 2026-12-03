#!/usr/bin/env bash
set -euo pipefail
umask 077

phase=${1:?missing release phase}
archive=${2:?missing archive}
commit=${3:?missing commit}
digest=${4:?missing digest}
run=${5:?missing run identity}
adapter=${6:?missing host adapter}
receipt=${7:?missing receipt output}
gate=$(dirname -- "${BASH_SOURCE[0]}")/release_gate.mjs
[[ $adapter == /* && -x $adapter && ! -e $receipt ]]
args=("$archive" "$commit" "$digest" "$run")
case "$phase" in
  stage) node "$gate" artifact "${args[@]}" ;;
  production)
    stage_receipt=${8:?missing staging receipt}
    node "$gate" stage "${args[@]}" "$stage_receipt"
    args+=("$stage_receipt")
    ;;
  *) exit 1 ;;
esac

# What: Receipt publication gate. Does: Publishes only a verified adapter response.
# Why: Failed or partial qualification must never appear as successful evidence to a later job.
pending=$(mktemp -- "${receipt}.XXXXXXXX")
trap 'rm -f -- "$pending"' EXIT
"$adapter" "${args[@]}" > "$pending"
node "$gate" "$phase" "$archive" "$commit" "$digest" "$run" "$pending"
mv -- "$pending" "$receipt"

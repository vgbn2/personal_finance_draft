#!/usr/bin/env bash
set -euo pipefail
umask 022

sha=${1:?usage: package_release.sh COMMIT_SHA OUTPUT_DIR}
output=${2:?usage: package_release.sh COMMIT_SHA OUTPUT_DIR}
[[ $sha =~ ^[0-9a-f]{40}$ && $(git rev-parse HEAD) == "$sha" ]]
[[ $(node -p 'process.versions.node.split(".")[0]') == 24 ]]
repo=$(git rev-parse --show-toplevel)
[[ $(uname -sm) == 'Linux x86_64' ]]
mkdir -p -- "$output"
output=$(realpath -- "$output")
[[ ! -e $output/sovereign.tar.gz && ! -e $output/sovereign.tar.gz.sha256 ]]
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -- "$work/app" "$work/home"

# What: Release input allowlist. Does: Exports committed runtime and compose trees only.
# Why: Worktree state, host config and the tracked developer build symlink must not enter the artifact.
git -C "$repo" archive "$sha" -- CMakeLists.txt Dockerfile docker-compose.yml .dockerignore package.json package-lock.json tsconfig.json sv backend frontend shared configs tools | tar -x -C "$work/app"
cd "$work/app"
export TZ=UTC LC_ALL=C SOURCE_DATE_EPOCH=0
npm_options=(--ignore-scripts --no-audit --no-fund)
[[ ${SOVEREIGN_RELEASE_OFFLINE:-0} != 1 ]] || npm_options+=(--offline)

# What: Isolated npm/Vite environment. Does: Keeps host dotenv, registry config and VITE_* variables out.
# Why: Ambient environment can change the bundle or accidentally serialize private deployment values.
clean=(env -i "PATH=$PATH" "HOME=$work/home" "TZ=$TZ" "LC_ALL=$LC_ALL" "SOURCE_DATE_EPOCH=$SOURCE_DATE_EPOCH" "npm_config_cache=${SOVEREIGN_RELEASE_NPM_CACHE:-$work/cache}")
"${clean[@]}" npm ci "${npm_options[@]}"
"${clean[@]}" npm run build
cmake -S backend/cpp_core -B "$work/core" -DCMAKE_BUILD_TYPE=Release -DSOVEREIGN_ENABLE_ONNX_RUNTIME=OFF
cmake --build "$work/core" --parallel 4 --target sovereign_wealth
if [[ ${SOVEREIGN_RELEASE_QUALIFY:-0} == 1 ]]; then
  git -C "$repo" archive "$sha" -- tests | tar -x
  cmake --build "$work/core" --parallel 4
  ctest --test-dir "$work/core" --output-on-failure
fi
mkdir -p build/core
install -m 755 "$work/core/sovereign_wealth" build/core/sovereign_wealth
printf '%s\n' "$sha" > RELEASE_COMMIT

# What: Normalized archive. Does: Fixes path order, timestamps, and user/group metadata.
# Why: Independent clean builds with matching inputs (both native and compose) can be compared byte for byte.
tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --format=gnu \
  -cf - RELEASE_COMMIT CMakeLists.txt Dockerfile docker-compose.yml .dockerignore package.json package-lock.json tsconfig.json sv backend frontend shared configs tools build node_modules |
  gzip -n > "$work/sovereign.tar.gz"
(cd "$work" && sha256sum sovereign.tar.gz > sovereign.tar.gz.sha256)
mv -- "$work/sovereign.tar.gz" "$work/sovereign.tar.gz.sha256" "$output/"

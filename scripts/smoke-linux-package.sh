#!/usr/bin/env bash
set -euo pipefail

package=$(realpath "$1")
root=$(cd "$(dirname "$0")/.." && pwd)
project=$(mktemp -d)
trap 'rm -rf "$project"' EXIT
cp -R "$root/examples/basic/src" "$root/examples/basic/partsandpatterns.config.ts" "$project/"

cd "$project"
printf '{"name":"release-smoke","private":true}\n' > package.json
bun add "$package"
bun run partsandpatterns build --title ReleaseSmoke --summary
test -x dist/ReleaseSmoke
test -s dist/data/game-000.pak
cd "$project/dist/data"
SDL_AUDIODRIVER=dummy SDL_VIDEODRIVER=x11 SDL_GPU_DRIVER=vulkan \
  XDG_DATA_HOME="$project/saves" xvfb-run -a "$project/dist/ReleaseSmoke" --frames 3 | tee summary.log
grep -Eq '"frames":3.*"drawCalls":[1-9]' summary.log

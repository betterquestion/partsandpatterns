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
bun run partsandpatterns build
test -s dist/game.js
SDL_AUDIODRIVER=dummy SDL_VIDEODRIVER=x11 SDL_GPU_DRIVER=vulkan \
  xvfb-run -a bun run partsandpatterns run --frames 3 --summary | tee summary.log
grep -Eq '"frames":3.*"drawCalls":[1-9]' summary.log

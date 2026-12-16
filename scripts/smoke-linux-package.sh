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
# Keep the shader tools installed on the runner out of the CLI search path.
mkdir -p "$project/shader-project" "$project/isolated-bin"
cp -R "$root/packages/core/test/fixtures/shaders/src" "$project/shader-project/"
ln -s "$(command -v bun)" "$project/isolated-bin/bun"
SDL_AUDIODRIVER=dummy SDL_VIDEODRIVER=x11 SDL_GPU_DRIVER=vulkan \
  xvfb-run -a env PATH="$project/isolated-bin" "$project/node_modules/.bin/partsandpatterns" \
  run --root "$project/shader-project" --frames 3 --width 720 --height 450 --screenshot "$project/shaders.png"
test -s "$project/shaders.png"
bun run partsandpatterns build --title ReleaseSmoke --summary
test -x dist/ReleaseSmoke
test -s dist/data/game-000.pak
cd "$project/dist/data"
SDL_AUDIODRIVER=dummy SDL_VIDEODRIVER=x11 SDL_GPU_DRIVER=vulkan \
  XDG_DATA_HOME="$project/saves" xvfb-run -a "$project/dist/ReleaseSmoke" --frames 3 | tee summary.log
grep -Eq '"frames":3.*"drawCalls":[1-9]' summary.log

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

# C modules have to typecheck, run and link from the installed package alone.
mkdir -p "$project/c-project/src"
cat > "$project/c-project/src/scale.c" <<'EOF'
#include <partsandpatterns.h>
PNP_EXPORT void scale(PnpMutableFloat32View values, float factor) {
  for (uint32_t i = 0; i < values.length; i++) values.data[i] *= factor;
}
EOF
cat > "$project/c-project/src/main.ts" <<'EOF'
import { createGame } from "partsandpatterns/app";
import { scale } from "./scale.c";
const values = new Float32Array([1, 2]);
scale(values, 3);
console.log("C module result: " + values.join());
export default createGame();
EOF
cat > "$project/c-project/tsconfig.json" <<'EOF'
{
  "compilerOptions": {
    "target": "es2022", "module": "esnext", "moduleResolution": "bundler", "lib": ["es2022"],
    "strict": true, "skipLibCheck": true, "allowImportingTsExtensions": true, "noEmit": true, "types": ["bun"]
  },
  "contentMappers": [{ "package": "partsandpatterns", "extensions": [".c"] }],
  "files": ["src/main.ts"]
}
EOF
bun add --dev @types/bun
bun x tsc -p "$project/c-project" --runExternalCode
(
  cd "$project/c-project"
  export SDL_AUDIODRIVER=dummy SDL_VIDEODRIVER=x11 SDL_GPU_DRIVER=vulkan
  xvfb-run -a "$project/node_modules/.bin/partsandpatterns" run --frames 3 | tee run.log
  grep -q "C module result: 3,6" run.log
  "$project/node_modules/.bin/partsandpatterns" build --title CModuleSmoke
  XDG_DATA_HOME="$project/saves" xvfb-run -a dist/CModuleSmoke --frames 3 | tee build.log
  grep -q "C module result: 3,6" build.log
)

bun run partsandpatterns build --title ReleaseSmoke --summary
test -x dist/ReleaseSmoke
test -s dist/data/game-000.pak
cd "$project/dist/data"
SDL_AUDIODRIVER=dummy SDL_VIDEODRIVER=x11 SDL_GPU_DRIVER=vulkan \
  XDG_DATA_HOME="$project/saves" xvfb-run -a "$project/dist/ReleaseSmoke" --frames 3 | tee summary.log
grep -Eq '"frames":3.*"drawCalls":[1-9]' summary.log

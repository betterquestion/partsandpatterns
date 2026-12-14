// Press Space to reverse the pass dependency while keeping both camera orders fixed.
import { createGame, system, Update } from "../../../../src/app/index.ts";
import { AssetFeature, Assets } from "../../../../src/assets/index.ts";
import { InputFeature, Keyboard, ScanCode } from "../../../../src/input/index.ts";
import { Color } from "../../../../src/math/index.ts";
import { PlatformResource } from "../../../../src/platform/index.ts";
import { Camera2D, RenderFeature, RenderGraphResource, RenderLayers, Sprite, Texture } from "../../../../src/render/index.ts";
import { Transform, TransformFeature } from "../../../../src/transform/index.ts";

const game = createGame().use(AssetFeature).use(TransformFeature).use(InputFeature).use(RenderFeature);
const graph = game.world.requireResource(RenderGraphResource);
const store = game.world.requireResource(Assets(Texture));

function card(layer: number, x: number, y: number, color: number[]) {
  const camera = game.world.spawn(
    Camera2D({ order: layer, clearColor: Color.linear(0.06, 0.09, 0.16) }),
    Transform.fromXYZ(0, 0, 10),
    RenderLayers({ mask: layer })
  );
  const size = 320;
  const pixels = new Uint8Array(size * size * 4);
  for(let row = 0; row < size; row++) {
    for(let col = 0; col < size; col++) {
      const u = Math.abs(col - size / 2);
      const v = Math.abs(row - size / 2);
      const corner = Math.hypot(Math.max(u - 122, 0), Math.max(v - 122, 0));
      if(corner > 36) continue;
      const shape = layer === 1 ? Math.hypot(u, v) : (u + v) * 0.75;
      const white = corner > 31 || (shape > 48 && shape < 73);
      pixels.set(white ? [250, 250, 255, 255] : color, (row * size + col) * 4);
    }
  }
  const texture = store.add({ width: size, height: size, pixels });
  game.world.spawn(Sprite({ texture, width: size, height: size }), RenderLayers({ mask: layer }), Transform.fromXYZ(x, y, 0));
  return camera;
}

const blue = card(1, -91, 47, [43, 107, 226, 255]);
const orange = card(2, 91, -47, [239, 92, 52, 255]);
let reversed = false;
game.addSystem(Update, system({ keys: Keyboard, platform: PlatformResource }, ({ keys, platform }) => {
  if(keys.justPressed(ScanCode.Space)) {
    reversed = !reversed;
    graph.setCameraDependencies(reversed ? [[orange, blue]] : []);
  }
  if(keys.justPressed(ScanCode.Escape)) platform.application.requestQuit();
}));

export default game;

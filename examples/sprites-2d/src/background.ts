import { system } from "sdl-ts/app";
import { Assets } from "sdl-ts/assets";
import { Commands } from "sdl-ts/ecs";
import { Color } from "sdl-ts/math";
import { Sprite, Texture } from "sdl-ts/render";
import { Transform } from "sdl-ts/transform";
import { makeTileTexture } from "./textures.ts";

export const setupBackground = system(
  { textures: Assets(Texture), commands: Commands },
  ({ textures, commands }) => {
    const tileTex = textures.add(makeTileTexture());

    // Background tile grid (Z = -10)
    const tileSize = 108;
    for(let gx = -4; gx <= 4; gx++) {
      for(let gy = -2; gy <= 2; gy++) {
        commands.spawn(
          Sprite({
            texture: tileTex,
            width: tileSize - 4,
            height: tileSize - 4,
            color: Color.white()
          }),
          Transform.fromXYZ(gx * tileSize, gy * tileSize, -10)
        );
      }
    }
  }
).named("Sprites2D::setupBackground");

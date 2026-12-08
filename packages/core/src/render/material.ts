import { defineAssetType } from "../assets/index.ts";
import type { Handle } from "../ecs/index.ts";
import { Color } from "../math/index.ts";
import type { TextureData } from "./mesh.ts";

export type AlphaMode = "opaque" | "blend";

export interface StandardMaterialData {
  baseColor: Color,
  emissive: Color,
  metallic: number,
  roughness: number,
  alphaMode: AlphaMode,
  baseColorTexture?: Handle<TextureData>,
  doubleSided: boolean,
  unlit: boolean
}

export interface StandardMaterialOptions {
  readonly baseColor?: Color,
  readonly emissive?: Color,
  readonly metallic?: number,
  readonly roughness?: number,
  readonly alphaMode?: AlphaMode,
  readonly baseColorTexture?: Handle<TextureData>,
  readonly doubleSided?: boolean,
  readonly unlit?: boolean
}

export const Material = defineAssetType<StandardMaterialData>("Material");

export function StandardMaterial(options: StandardMaterialOptions = {}): StandardMaterialData {
  return {
    baseColor: options.baseColor ? options.baseColor.clone() : Color.white(),
    emissive: options.emissive ? options.emissive.clone() : Color.black(),
    metallic: options.metallic ?? 0.0,
    roughness: options.roughness ?? 0.5,
    alphaMode: options.alphaMode ?? "opaque",
    baseColorTexture: options.baseColorTexture,
    doubleSided: options.doubleSided ?? false,
    unlit: options.unlit ?? false
  };
}

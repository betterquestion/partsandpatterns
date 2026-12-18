import { defineAssetType } from "../assets/index.ts";
import type { Handle } from "../ecs/index.ts";
import { Color } from "../math/index.ts";
import type { CustomMaterialOptions } from "./shader.ts";
import type { TextureData } from "./mesh.ts";

export type AlphaMode = "opaque" | "mask" | "blend" | "additive";

export interface StandardMaterialData {
  custom?: CustomMaterialOptions,
  reactive?: boolean,
  baseColor: Color,
  emissive: Color,
  metallic: number,
  roughness: number,
  alphaMode: AlphaMode,
  alphaCutoff?: number,
  baseColorTexture?: Handle<TextureData>,
  metallicRoughnessTexture?: Handle<TextureData>,
  normalTexture?: Handle<TextureData>,
  normalScale?: number,
  occlusionTexture?: Handle<TextureData>,
  occlusionStrength?: number,
  emissiveTexture?: Handle<TextureData>,
  doubleSided: boolean,
  unlit: boolean
}

export interface StandardMaterialOptions {
  readonly reactive?: boolean,
  readonly baseColor?: Color,
  readonly emissive?: Color,
  readonly metallic?: number,
  readonly roughness?: number,
  readonly alphaMode?: AlphaMode,
  readonly alphaCutoff?: number,
  readonly baseColorTexture?: Handle<TextureData>,
  readonly metallicRoughnessTexture?: Handle<TextureData>,
  readonly normalTexture?: Handle<TextureData>,
  readonly normalScale?: number,
  readonly occlusionTexture?: Handle<TextureData>,
  readonly occlusionStrength?: number,
  readonly emissiveTexture?: Handle<TextureData>,
  readonly doubleSided?: boolean,
  readonly unlit?: boolean
}

export const Material = defineAssetType<StandardMaterialData>("Material");

export function isTransparent(mode: AlphaMode) {
  return mode === "blend" || mode === "additive";
}

export function CustomMaterial(options: CustomMaterialOptions): StandardMaterialData {
  const material = StandardMaterial({ alphaMode: options.blend === "alpha" ? "blend" : options.blend ?? "opaque", doubleSided: options.cull === "none" });
  if(options.motion && options.motion !== "off") {
    if(isTransparent(material.alphaMode) || options.depthTest === false || options.depthWrite === false) {
      throw new RangeError("Custom motion requires an opaque depth-tested depth writer");
    }
    if(options.motion === "rigid" && (options.instanceCount ?? 1) !== 1) {
      throw new RangeError("Custom instances require a motion shader");
    }
  }
  material.custom = options;
  const count = options.instanceCount ?? 1;
  if(!Number.isInteger(count) || count < 1 || count > 0xffffffff) {
    throw new RangeError("CustomMaterial instanceCount must be a positive uint32");
  }
  return material;
}

export function StandardMaterial(options: StandardMaterialOptions = {}): StandardMaterialData {
  return {
    ...(options.reactive ? { reactive: true } : {}),
    baseColor: options.baseColor ? options.baseColor.clone() : Color.white(),
    emissive: options.emissive ? options.emissive.clone() : Color.black(),
    metallic: options.metallic ?? 0.0,
    roughness: options.roughness ?? 0.5,
    alphaMode: options.alphaMode ?? "opaque",
    ...(options.alphaCutoff !== undefined ? { alphaCutoff: options.alphaCutoff } : {}),
    baseColorTexture: options.baseColorTexture,
    ...(options.metallicRoughnessTexture !== undefined ? { metallicRoughnessTexture: options.metallicRoughnessTexture } : {}),
    ...(options.normalTexture !== undefined ? { normalTexture: options.normalTexture } : {}),
    ...(options.normalScale !== undefined ? { normalScale: options.normalScale } : {}),
    ...(options.occlusionTexture !== undefined ? { occlusionTexture: options.occlusionTexture } : {}),
    ...(options.occlusionStrength !== undefined ? { occlusionStrength: options.occlusionStrength } : {}),
    ...(options.emissiveTexture !== undefined ? { emissiveTexture: options.emissiveTexture } : {}),
    doubleSided: options.doubleSided ?? false,
    unlit: options.unlit ?? false
  };
}

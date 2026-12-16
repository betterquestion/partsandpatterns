import { defineAssetType } from "../assets/index.ts";
import { Component, handle, managed, type Handle } from "../ecs/index.ts";
import { Vec2, Vec4 } from "../math/index.ts";
import { Sprite } from "./components.ts";
import type { TextureData } from "./mesh.ts";

export interface SpriteAtlasRegionInput {
  readonly x: number,
  readonly y: number,
  readonly width: number,
  readonly height: number,
  readonly pivotX?: number,
  readonly pivotY?: number
}

export interface SpriteAtlasRegion {
  readonly name: string,
  readonly x: number,
  readonly y: number,
  readonly width: number,
  readonly height: number,
  readonly uvRect: Vec4,
  readonly pivot: Vec2
}

export interface SpriteAtlasData {
  readonly texture: Handle<TextureData>,
  readonly texturePath?: string,
  readonly imageWidth: number,
  readonly imageHeight: number,
  readonly regions: Readonly<Record<string, SpriteAtlasRegion>>,
  readonly orderedNames: readonly string[]
}

export const SpriteAtlas = defineAssetType<SpriteAtlasData>("SpriteAtlas");

export interface CreateSpriteAtlasOptions {
  /** Optional texel inset (e.g. 0.5 or 0.01) to prevent edge bleeding across adjacent atlas cells. Default: 0. */
  readonly inset?: number,
  readonly texturePath?: string
}

function buildRegion(
  name: string,
  input: SpriteAtlasRegionInput,
  imageWidth: number,
  imageHeight: number,
  inset: number
): SpriteAtlasRegion {
  const safeW = Math.max(1, imageWidth);
  const safeH = Math.max(1, imageHeight);
  const clampedInsetX = Math.min(inset, input.width * 0.25);
  const clampedInsetY = Math.min(inset, input.height * 0.25);
  const u0 = (input.x + clampedInsetX) / safeW;
  const v0 = (input.y + clampedInsetY) / safeH;
  const u1 = (input.x + input.width - clampedInsetX) / safeW;
  const v1 = (input.y + input.height - clampedInsetY) / safeH;
  return {
    name,
    x: input.x,
    y: input.y,
    width: input.width,
    height: input.height,
    uvRect: new Vec4(u0, v0, u1, v1),
    pivot: new Vec2(input.pivotX ?? 0.5, input.pivotY ?? 0.5)
  };
}

/** Creates a SpriteAtlasData from a dictionary of named pixel rectangles. */
export function createSpriteAtlas(
  texture: Handle<TextureData>,
  imageWidth: number,
  imageHeight: number,
  regionInputs: Readonly<Record<string, SpriteAtlasRegionInput>>,
  options: CreateSpriteAtlasOptions = {}
): SpriteAtlasData {
  const inset = options.inset ?? 0;
  const regions: Record<string, SpriteAtlasRegion> = {};
  const orderedNames: string[] = [];
  for(const [name, input] of Object.entries(regionInputs)) {
    regions[name] = buildRegion(name, input, imageWidth, imageHeight, inset);
    orderedNames.push(name);
  }
  return {
    texture,
    texturePath: options.texturePath,
    imageWidth,
    imageHeight,
    regions,
    orderedNames
  };
}

export interface GridSpriteAtlasOptions extends CreateSpriteAtlasOptions {
  readonly columns?: number,
  readonly rows?: number,
  readonly margin?: number,
  readonly spacing?: number,
  readonly names?: readonly string[]
}

/** Slices a uniform grid spritesheet into a SpriteAtlasData (row-major order). */
export function createGridSpriteAtlas(
  texture: Handle<TextureData>,
  imageWidth: number,
  imageHeight: number,
  tileWidth: number,
  tileHeight: number,
  options: GridSpriteAtlasOptions = {}
): SpriteAtlasData {
  const margin = options.margin ?? 0;
  const spacing = options.spacing ?? 0;
  const inset = options.inset ?? 0;
  const strideX = tileWidth + spacing;
  const strideY = tileHeight + spacing;
  const cols = options.columns ?? Math.max(1, Math.floor((imageWidth - margin * 2 + spacing) / Math.max(1, strideX)));
  const rows = options.rows ?? Math.max(1, Math.floor((imageHeight - margin * 2 + spacing) / Math.max(1, strideY)));

  const regions: Record<string, SpriteAtlasRegion> = {};
  const orderedNames: string[] = [];
  let idx = 0;
  for(let r = 0; r < rows; r++) {
    for(let c = 0; c < cols; c++) {
      const name = options.names?.[idx] ?? String(idx);
      const x = margin + c * strideX;
      const y = margin + r * strideY;
      regions[name] = buildRegion(name, { x, y, width: tileWidth, height: tileHeight }, imageWidth, imageHeight, inset);
      orderedNames.push(name);
      idx++;
    }
  }
  return {
    texture,
    texturePath: options.texturePath,
    imageWidth,
    imageHeight,
    regions,
    orderedNames
  };
}

interface TexturePackerFrame {
  readonly filename?: string,
  readonly frame: { readonly x: number, readonly y: number, readonly w: number, readonly h: number },
  readonly pivot?: { readonly x: number, readonly y: number }
}

interface TexturePackerJson {
  readonly frames: Readonly<Record<string, TexturePackerFrame>> | readonly TexturePackerFrame[],
  readonly meta?: {
    readonly image?: string,
    readonly size?: { readonly w: number, readonly h: number }
  }
}

/** Parses standard TexturePacker Hash/Array JSON into a SpriteAtlasData. */
export function parseSpriteAtlasJson(
  json: string | TexturePackerJson,
  texture: Handle<TextureData>,
  options: CreateSpriteAtlasOptions = {}
): SpriteAtlasData {
  const parsed: TexturePackerJson = typeof json === "string" ? (JSON.parse(json) as TexturePackerJson) : json;
  const imageWidth = parsed.meta?.size?.w ?? 1;
  const imageHeight = parsed.meta?.size?.h ?? 1;
  const inputs: Record<string, SpriteAtlasRegionInput> = {};

  if(Array.isArray(parsed.frames)) {
    const frames = parsed.frames as readonly TexturePackerFrame[];
    for(let i = 0; i < frames.length; i++) {
      const item = frames[i]!;
      const name = item.filename ?? String(i);
      inputs[name] = {
        x: item.frame.x,
        y: item.frame.y,
        width: item.frame.w,
        height: item.frame.h,
        pivotX: item.pivot?.x,
        pivotY: item.pivot?.y
      };
    }
  } else if(parsed.frames && typeof parsed.frames === "object") {
    for(const [name, item] of Object.entries(parsed.frames)) {
      inputs[name] = {
        x: item.frame.x,
        y: item.frame.y,
        width: item.frame.w,
        height: item.frame.h,
        pivotX: item.pivot?.x,
        pivotY: item.pivot?.y
      };
    }
  }

  return createSpriteAtlas(texture, imageWidth, imageHeight, inputs, {
    inset: options.inset,
    texturePath: options.texturePath ?? parsed.meta?.image
  });
}

/** Resolves a region from a SpriteAtlasData by region name or numeric index. */
export function getAtlasRegion(atlas: SpriteAtlasData, nameOrIndex: string | number): SpriteAtlasRegion | undefined {
  if(typeof nameOrIndex === "number") {
    const name = atlas.orderedNames[nameOrIndex];
    return name !== undefined ? atlas.regions[name] : undefined;
  }
  return atlas.regions[nameOrIndex];
}

/**
 * Attaches a SpriteAtlas region to a Sprite entity. RenderFeature automatically
 * synchronizes Sprite.texture and Sprite.uvRect from the referenced atlas region.
 */
export const AtlasSprite = Component.Struct(
  "AtlasSprite",
  {
    atlas: handle<SpriteAtlasData>(),
    region: managed<string | number>(() => 0)
  },
  {
    requires: [() => Sprite()]
  }
);

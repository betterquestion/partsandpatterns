import { defineAssetType } from "../assets/index.ts";
import { bool, color, Component, handle } from "../ecs/index.ts";
import { Color } from "../math/index.ts";
import { GlobalTransform, Transform } from "../transform/index.ts";
import { getAtlasRegion, type SpriteAtlasData } from "./atlas.ts";
import { Visibility } from "./components.ts";
import { createMeshData, type MeshData } from "./mesh.ts";

export const TILE_EMPTY = -1;
export const TILE_FLIP_H = 0x20000000;
export const TILE_FLIP_V = 0x10000000;
export const TILE_ID_MASK = 0x0fffffff;

export interface TilemapLayerInput {
  readonly name: string,
  readonly tiles: Int32Array | readonly number[],
  readonly solid?: boolean,
  readonly solidTileIds?: readonly number[] | ReadonlySet<number>,
  readonly zOffset?: number,
  readonly visible?: boolean,
  readonly color?: Color
}

export interface TilemapLayerData {
  readonly name: string,
  readonly tiles: Int32Array,
  solid: boolean,
  solidTileIds: ReadonlySet<number> | null,
  zOffset: number,
  visible: boolean,
  color: Color
}

export interface TilemapData {
  readonly width: number,
  readonly height: number,
  readonly tileWidth: number,
  readonly tileHeight: number,
  readonly chunkSize: number,
  readonly layers: TilemapLayerData[],
  version: number
}

export const Tilemap = defineAssetType<TilemapData>("Tilemap");

export interface CreateTilemapOptions {
  readonly width: number,
  readonly height: number,
  readonly tileWidth?: number,
  readonly tileHeight?: number,
  readonly chunkSize?: number,
  readonly layers: readonly TilemapLayerInput[]
}

/** Creates a 2D TilemapData asset with one or more tile layers. Empty tiles use -1 (TILE_EMPTY). */
export function createTilemap(options: CreateTilemapOptions): TilemapData {
  const width = Math.max(1, Math.trunc(options.width));
  const height = Math.max(1, Math.trunc(options.height));
  const tileWidth = options.tileWidth ?? 1;
  const tileHeight = options.tileHeight ?? 1;
  const chunkSize = Math.max(1, Math.trunc(options.chunkSize ?? 16));
  const cellCount = width * height;

  const layers: TilemapLayerData[] = options.layers.map(layer => {
    const tiles = new Int32Array(cellCount);
    tiles.fill(TILE_EMPTY);
    const src = layer.tiles;
    const len = Math.min(cellCount, src.length);
    for(let i = 0; i < len; i++) {
      tiles[i] = src[i]!;
    }
    const solidTileIds = layer.solidTileIds
      ? (layer.solidTileIds instanceof Set ? layer.solidTileIds : new Set(layer.solidTileIds))
      : null;
    return {
      name: layer.name,
      tiles,
      solid: layer.solid ?? false,
      solidTileIds,
      zOffset: layer.zOffset ?? 0,
      visible: layer.visible ?? true,
      color: layer.color ?? Color.white()
    };
  });

  return {
    width,
    height,
    tileWidth,
    tileHeight,
    chunkSize,
    layers,
    version: 1
  };
}

/** Reads a tile value at (tx, ty) on the given layer, returning TILE_EMPTY (-1) if out of bounds. */
export function getTile(tilemap: TilemapData, layerIndex: number, tx: number, ty: number): number {
  const layer = tilemap.layers[layerIndex];
  if(!layer || tx < 0 || ty < 0 || tx >= tilemap.width || ty >= tilemap.height) return TILE_EMPTY;
  return layer.tiles[ty * tilemap.width + tx]!;
}

/** Sets a tile value at (tx, ty) on the given layer and increments tilemap.version if changed. */
export function setTile(tilemap: TilemapData, layerIndex: number, tx: number, ty: number, tileId: number): boolean {
  const layer = tilemap.layers[layerIndex];
  if(!layer || tx < 0 || ty < 0 || tx >= tilemap.width || ty >= tilemap.height) return false;
  const idx = ty * tilemap.width + tx;
  if(layer.tiles[idx] === tileId) return false;
  layer.tiles[idx] = tileId;
  tilemap.version++;
  return true;
}

export interface TilemapChunkMesh {
  readonly layerIndex: number,
  readonly chunkX: number,
  readonly chunkY: number,
  readonly zOffset: number,
  readonly color: Color,
  readonly mesh: MeshData,
  readonly tileCount: number
}

export interface BuildTilemapChunkOptions {
  /** When true (default), row 0 is at the top of the map in Y-up 2D world coordinates. */
  readonly originYUp?: boolean
}

/**
 * Builds chunked, batched quad meshes for every visible non-empty chunk of a TilemapData
 * using UV rectangles from the provided SpriteAtlasData.
 */
export function buildTilemapChunkMeshes(
  tilemap: TilemapData,
  atlas: SpriteAtlasData,
  options: BuildTilemapChunkOptions = {}
): TilemapChunkMesh[] {
  const originYUp = options.originYUp ?? true;
  const cs = Math.max(1, tilemap.chunkSize);
  const chunksX = Math.ceil(tilemap.width / cs);
  const chunksY = Math.ceil(tilemap.height / cs);
  const tw = tilemap.tileWidth;
  const th = tilemap.tileHeight;
  const result: TilemapChunkMesh[] = [];

  for(let li = 0; li < tilemap.layers.length; li++) {
    const layer = tilemap.layers[li]!;
    if(!layer.visible) continue;

    for(let cy = 0; cy < chunksY; cy++) {
      const yStart = cy * cs;
      const yEnd = Math.min(tilemap.height, yStart + cs);
      for(let cx = 0; cx < chunksX; cx++) {
        const xStart = cx * cs;
        const xEnd = Math.min(tilemap.width, xStart + cs);

        // Count non-empty tiles in this chunk first to allocate exact typed arrays
        let tileCount = 0;
        for(let ty = yStart; ty < yEnd; ty++) {
          const rowOff = ty * tilemap.width;
          for(let tx = xStart; tx < xEnd; tx++) {
            const raw = layer.tiles[rowOff + tx]!;
            if(raw < 0) continue;
            const tileId = raw & TILE_ID_MASK;
            if(getAtlasRegion(atlas, tileId)) tileCount++;
          }
        }
        if(tileCount === 0) continue;

        const positions = new Float32Array(tileCount * 4 * 3);
        const normals = new Float32Array(tileCount * 4 * 3);
        const uvs = new Float32Array(tileCount * 4 * 2);
        const indices = new Uint32Array(tileCount * 6);

        let vCursor = 0;
        let iCursor = 0;
        const z = layer.zOffset;

        for(let ty = yStart; ty < yEnd; ty++) {
          const rowOff = ty * tilemap.width;
          const worldY0 = originYUp ? (tilemap.height - 1 - ty) * th : ty * th;
          const worldY1 = worldY0 + th;
          for(let tx = xStart; tx < xEnd; tx++) {
            const raw = layer.tiles[rowOff + tx]!;
            if(raw < 0) continue;
            const tileId = raw & TILE_ID_MASK;
            const region = getAtlasRegion(atlas, tileId);
            if(!region) continue;

            const flipH = (raw & TILE_FLIP_H) !== 0;
            const flipV = (raw & TILE_FLIP_V) !== 0;
            const u0 = flipH ? region.uvRect.z : region.uvRect.x;
            const u1 = flipH ? region.uvRect.x : region.uvRect.z;
            // Quad bottom-left maps to v1 (bottom of image) and top-left maps to v0 (top of image)
            const vTop = flipV ? region.uvRect.w : region.uvRect.y;
            const vBot = flipV ? region.uvRect.y : region.uvRect.w;

            const worldX0 = tx * tw;
            const worldX1 = worldX0 + tw;

            const baseV = vCursor;
            const pOff = baseV * 3;
            const uvOff = baseV * 2;

            // 0: bottom-left
            positions[pOff] = worldX0;
            positions[pOff + 1] = worldY0;
            positions[pOff + 2] = z;
            normals[pOff + 2] = 1;
            uvs[uvOff] = u0;
            uvs[uvOff + 1] = vBot;

            // 1: bottom-right
            positions[pOff + 3] = worldX1;
            positions[pOff + 4] = worldY0;
            positions[pOff + 5] = z;
            normals[pOff + 5] = 1;
            uvs[uvOff + 2] = u1;
            uvs[uvOff + 3] = vBot;

            // 2: top-right
            positions[pOff + 6] = worldX1;
            positions[pOff + 7] = worldY1;
            positions[pOff + 8] = z;
            normals[pOff + 8] = 1;
            uvs[uvOff + 4] = u1;
            uvs[uvOff + 5] = vTop;

            // 3: top-left
            positions[pOff + 9] = worldX0;
            positions[pOff + 10] = worldY1;
            positions[pOff + 11] = z;
            normals[pOff + 11] = 1;
            uvs[uvOff + 6] = u0;
            uvs[uvOff + 7] = vTop;

            indices[iCursor] = baseV;
            indices[iCursor + 1] = baseV + 1;
            indices[iCursor + 2] = baseV + 2;
            indices[iCursor + 3] = baseV;
            indices[iCursor + 4] = baseV + 2;
            indices[iCursor + 5] = baseV + 3;

            vCursor += 4;
            iCursor += 6;
          }
        }

        result.push({
          layerIndex: li,
          chunkX: cx,
          chunkY: cy,
          zOffset: z,
          color: layer.color,
          mesh: createMeshData(positions, normals, uvs, indices),
          tileCount
        });
      }
    }
  }

  return result;
}

export interface TilemapColliderRect {
  readonly x: number,
  readonly y: number,
  readonly width: number,
  readonly height: number,
  readonly centerX: number,
  readonly centerY: number,
  readonly halfWidth: number,
  readonly halfHeight: number
}

export interface GenerateTilemapCollidersOptions {
  /** Specific layer indices to include. Defaults to all layers marked `solid: true` or with `solidTileIds`. */
  readonly layerIndices?: readonly number[],
  /** When true (default), row 0 is at the top of the map in Y-up 2D world coordinates. */
  readonly originYUp?: boolean
}

/**
 * Generates minimal greedy-merged 2D AABB collider rectangles from solid tilemap cells
 * in the tilemap's local coordinate space.
 */
export function generateTilemapColliderRects(
  tilemap: TilemapData,
  options: GenerateTilemapCollidersOptions = {}
): TilemapColliderRect[] {
  const w = tilemap.width;
  const h = tilemap.height;
  const originYUp = options.originYUp ?? true;
  const solidGrid = new Uint8Array(w * h);

  const indices = options.layerIndices ?? tilemap.layers.map((_, idx) => idx);
  for(let k = 0; k < indices.length; k++) {
    const layer = tilemap.layers[indices[k]!];
    if(!layer) continue;
    if(!options.layerIndices && !layer.solid && !layer.solidTileIds) continue;
    for(let i = 0; i < w * h; i++) {
      const raw = layer.tiles[i]!;
      if(raw < 0) continue;
      const tileId = raw & TILE_ID_MASK;
      if(layer.solidTileIds) {
        if(layer.solidTileIds.has(tileId)) solidGrid[i] = 1;
      } else {
        solidGrid[i] = 1;
      }
    }
  }

  const visited = new Uint8Array(w * h);
  const rects: TilemapColliderRect[] = [];
  const tw = tilemap.tileWidth;
  const th = tilemap.tileHeight;

  for(let ty = 0; ty < h; ty++) {
    for(let tx = 0; tx < w; tx++) {
      const idx = ty * w + tx;
      if(!solidGrid[idx] || visited[idx]) continue;

      // Expand horizontally
      let runW = 1;
      while(tx + runW < w) {
        const nextIdx = ty * w + (tx + runW);
        if(!solidGrid[nextIdx] || visited[nextIdx]) break;
        runW++;
      }

      // Expand vertically while every cell in [tx .. tx + runW) is solid & unvisited
      let runH = 1;
      outer: while(ty + runH < h) {
        const rowBase = (ty + runH) * w;
        for(let dx = 0; dx < runW; dx++) {
          const checkIdx = rowBase + tx + dx;
          if(!solidGrid[checkIdx] || visited[checkIdx]) break outer;
        }
        runH++;
      }

      // Mark visited
      for(let dy = 0; dy < runH; dy++) {
        const rowBase = (ty + dy) * w;
        for(let dx = 0; dx < runW; dx++) {
          visited[rowBase + tx + dx] = 1;
        }
      }

      const worldX = tx * tw;
      const worldW = runW * tw;
      const worldH = runH * th;
      const worldY = originYUp ? (h - (ty + runH)) * th : ty * th;

      rects.push({
        x: worldX,
        y: worldY,
        width: worldW,
        height: worldH,
        centerX: worldX + worldW * 0.5,
        centerY: worldY + worldH * 0.5,
        halfWidth: worldW * 0.5,
        halfHeight: worldH * 0.5
      });
    }
  }

  return rects;
}

/**
 * Renders a 2D TilemapData asset using chunked batched meshes and the referenced SpriteAtlas.
 */
export const Tilemap2D = Component.Struct(
  "Tilemap2D",
  {
    tilemap: handle<TilemapData>(),
    atlas: handle<SpriteAtlasData>(),
    color: color(1, 1, 1, 1),
    originYUp: bool(true)
  },
  {
    requires: [() => Transform(), () => GlobalTransform(), () => Visibility()]
  }
);

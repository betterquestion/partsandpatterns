import { TemporalHistory } from "./temporal.ts";
import { skinRadius } from "./skinning.ts";
import { Feature, PostUpdate, Render, system, type Game } from "../app/index.ts";
import { VisibilityPlan } from "./visibility.ts";
import { MeshScratch, PackedMaterialTable, PackedMeshScratch, spriteIntersectsFrustum, SpriteScratch } from "./culling.ts";
import { AssetUploads } from "../assets/uploads.ts";
import { AssetFeature, Assets, AssetServer, parseAssetPath } from "../assets/index.ts";
import { mut, optional, query, type Entity, type Handle, type World } from "../ecs/index.ts";
import { Color, Frustum, Mat4, Vec2, Vec3, Vec4 } from "../math/index.ts";
import { getNativeHostGlobal, PlatformResource } from "../platform/index.ts";
import { Time } from "../time/index.ts";
import { ChildOf, GlobalTransform, TransformFeature, TransformPropagateSet } from "../transform/index.ts";
import { AtlasSprite, getAtlasRegion, parseSpriteAtlasJson, SpriteAtlas, type SpriteAtlasData } from "./atlas.ts";
import {
  AmbientLight,
  Bloom,
  Fog,
  Camera2D,
  Camera3D,
  CastShadows,
  ColorGrading,
  DirectionalLight,
  InheritedVisibility,
  Mesh3D,
  MeshMaterial,
  Skin,
  PointLight,
  ReceiveShadows,
  RenderLayers,
  SpotLight,
  Sprite,
  Fxaa,
  TAA,
  TemporalSampling,
  Tonemapping,
  Visibility,
  type TonemappingMode,
  type VisibilityMode
} from "./components.ts";
import {
  createDefaultRenderBackend,
  GizmoSourceResource,
  NativeGpuRenderBackend,
  type RenderBackend,
  RenderBackendResource,
  RenderGraph,
  RenderGraphResource,
  RenderStats,
  UiOverlaySourceResource,
  type ExtractedBloom,
  type ExtractedCamera,
  type ExtractedCameraPass,
  type ExtractedColorGrading,
  type ExtractedDirectionalLight,
  type ExtractedMeshDraw,
  type ExtractedPointLight,
  type ExtractedSpotLight,
  type ExtractedSpriteDraw,
  type PackedMeshBatch,
  type PackedSpriteBatch,
  type RenderFramePacket
} from "./gpu.ts";
import { Shader, StorageBuffer, type ShaderData } from "./shader.ts";
import { isTransparent, Material, StandardMaterial, type StandardMaterialData } from "./material.ts";
import { Mesh, Texture, type MeshData, type TextureData } from "./mesh.ts";
import {
  createParticleTexture,
  ParticleEmitter,
  ParticlePool,
  ParticleStats,
  type ParticleEmitterSnapshot
} from "./particles.ts";
import {
  buildTilemapChunkMeshes,
  Tilemap,
  Tilemap2D,
  type TilemapChunkMesh,
  type TilemapData
} from "./tilemap.ts";
import {
  GltfScene,
  loadGltfMeshAsset,
  loadGltfSceneAsset,
  resolveGltfRelativeUri,
  SceneRoot,
  spawnGltfSceneChildren,
  type GltfSceneData
} from "./gltf.ts";

const FALLBACK_MATERIAL = StandardMaterial();
const DEFAULT_ENTITY_LAYERS = 1;
const DEFAULT_LIGHT_LAYERS = 0xffffffff;
const MAX_VISIBILITY_DEPTH = 4096;
const EMPTY_F32 = new Float32Array(0);
const EMPTY_U32 = new Uint32Array(0);

export class RenderFeature extends Feature {
  static override readonly requires = [TransformFeature, AssetFeature];
  build(game: Game): void {
    const assets = game.world.requireResource(AssetServer);
    const meshStore = assets.ensureStore(Mesh);
    assets.ensureStore(Material);
    const textureStore = assets.ensureStore(Texture);
    assets.ensureStore(GltfScene);
    assets.ensureStore(SpriteAtlas);
    assets.ensureStore(Tilemap);

    assets.registerLoader(SpriteAtlas, async (path, fs) => {
      const { filePath } = parseAssetPath(path);
      const rawText = await fs.readAssetText(filePath);
      const parsed = JSON.parse(rawText) as { meta?: { image?: string } };
      let textureHandle = 0 as Handle<TextureData>;
      if(parsed.meta?.image) {
        const imgPath = resolveGltfRelativeUri(filePath, parsed.meta.image);
        textureHandle = assets.load(Texture, imgPath);
      }
      return parseSpriteAtlasJson(rawText, textureHandle);
    });

    // Register native SDL3_image Texture loader when running inside the native host
    assets.registerLoader(Texture, async (path, fs) => {
      const { filePath } = parseAssetPath(path);
      const bytes = await fs.readAssetBytes(filePath);
      const host = getNativeHostGlobal();
      if(!host?.image) {
        throw new Error(`Texture decoding for "${path}" requires the native SDL3_image host`);
      }
      return host.image.decode(bytes);
    });

    // Register native cgltf Mesh loader supporting sub-asset paths like "models/cube.glb#Mesh0" and "#Mesh0.1"
    assets.registerLoader(Mesh, (path, fs) => loadGltfMeshAsset(path, fs));

    // Register native cgltf Scene loader supporting full node hierarchies, multi-primitive meshes, and PBR materials
    assets.registerLoader(GltfScene, (path, fs) => loadGltfSceneAsset(path, fs, assets));

    if(!game.world.hasResource(AmbientLight)) {
      game.insertResource(AmbientLight);
    }
    if(!game.world.hasResource(RenderStats)) {
      game.insertResource(RenderStats);
    }
    if(!game.world.hasResource(ParticleStats)) {
      game.insertResource(ParticleStats);
    }
    if(!game.world.hasResource(RenderBackendResource)) {
      game.insertResource(RenderBackendResource, createDefaultRenderBackend());
    }
    if(!game.world.hasResource(GizmoSourceResource)) {
      game.insertResource(GizmoSourceResource);
    }
    if(!game.world.hasResource(UiOverlaySourceResource)) {
      game.insertResource(UiOverlaySourceResource);
    }

    let submitted = false;
    const graph = new RenderGraph()
      .addNode({
        name: "SubmitFrame",
        run(packet, backend, stats) {
          submitted = backend.renderFrame(packet, stats) !== false;
        }
      });
    game.insertResource(RenderGraphResource, graph);

    type EcsArchetype = ReturnType<World["_archetypes"]> extends IterableIterator<infer A> ? A : never;
    const scratchLoc: { arch: EcsArchetype | undefined, row: number } = { arch: undefined, row: -1 };
    const visibility = new VisibilityPlan(game.world);
    const visVisited = new Set<Entity>();

    const spawnedSceneRoots = new Map<Entity, { handle: Handle<GltfSceneData>, children: readonly Entity[] }>();

    // Spawn loaded SceneRoot hierarchies before transform propagation so GlobalTransforms compute on the same frame
    game.addSystem(
      PostUpdate,
      system(
        {
          sceneRoots: query({ sr: SceneRoot }),
          scenes: Assets(GltfScene)
        },
        ({ sceneRoots, scenes }) => {
          if(spawnedSceneRoots.size > 0) {
            for(const entity of spawnedSceneRoots.keys()) {
              if(!game.world.alive(entity)) {
                spawnedSceneRoots.delete(entity);
              }
            }
          }

          for(const { $entity: entity, sr } of sceneRoots) {
            const sceneHandle = sr.scene;
            const prev = spawnedSceneRoots.get(entity);
            if(prev && prev.handle === sceneHandle) continue;

            const sceneData = scenes.get(sceneHandle);
            if(!sceneData) continue;

            if(prev) {
              for(let i = 0; i < prev.children.length; i++) {
                const child = prev.children[i]!;
                if(game.world.alive(child)) {
                  game.world.despawn(child);
                }
              }
            }

            const spawned = spawnGltfSceneChildren(game.world, entity, sceneData, {
              castShadows: game.world.has(entity, CastShadows),
              receiveShadows: game.world.has(entity, ReceiveShadows)
            });
            spawnedSceneRoots.set(entity, {
              handle: sceneHandle,
              children: spawned.entities
            });
          }
        }
      ).named("RenderFeature::spawnScenes").before(TransformPropagateSet)
    );

    function readRenderLayers(entity: Entity, fallback: number): number {
      if(game.world._locateEntity(entity, scratchLoc) && scratchLoc.arch) {
        const cols = scratchLoc.arch.columns.get(RenderLayers.id);
        if(cols) {
          return ((cols.mask as Uint32Array)[scratchLoc.row]!) >>> 0;
        }
      }
      return fallback;
    }

    function readCameraPostFx(entity: Entity, defaultTonemap: TonemappingMode): {
      bloom: ExtractedBloom | undefined,
      colorGrading: ExtractedColorGrading | undefined,
      tonemapping: TonemappingMode
    } {
      let bloom: ExtractedBloom | undefined;
      let colorGrading: ExtractedColorGrading | undefined;
      let tonemapping: TonemappingMode = defaultTonemap;

      if(game.world._locateEntity(entity, scratchLoc) && scratchLoc.arch) {
        const row = scratchLoc.row;
        const bloomCols = scratchLoc.arch.columns.get(Bloom.id);
        if(bloomCols) {
          bloom = {
            intensity: (bloomCols.intensity as Float32Array)[row]!,
            threshold: (bloomCols.threshold as Float32Array)[row]!
          };
        }
        const gradingCols = scratchLoc.arch.columns.get(ColorGrading.id);
        if(gradingCols) {
          colorGrading = {
            exposure: (gradingCols.exposure as Float32Array)[row]!,
            saturation: (gradingCols.saturation as Float32Array)[row]!
          };
        }
        const tmCols = scratchLoc.arch.columns.get(Tonemapping.id);
        if(tmCols) {
          tonemapping = (tmCols.mode as TonemappingMode[])[row]!;
        }
      }
      return { bloom, colorGrading, tonemapping };
    }

    // Visibility propagation in PostUpdate (with cycle guard and explicit "visible" ancestor short-circuit)
    game.addSystem(
      PostUpdate,
      system(
        { vis: query({ v: Visibility, iv: mut(InheritedVisibility) }) },
        ({ vis }) => {
          const propagate = getNativeHostGlobal()?.propagateVisibility;
          if(propagate) return visibility.run(propagate);
          for(const { $entity: entity, v, iv } of vis) {
            const mode = v.mode;
            if(mode === "hidden") {
              if(iv.visible) iv.visible = false;
              continue;
            }
            if(mode === "visible") {
              if(!iv.visible) iv.visible = true;
              continue;
            }
            // Inherited: walk up ChildOf chain with cycle guard; stop on explicit "visible" or "hidden"
            visVisited.clear();
            visVisited.add(entity);
            let visible = true;
            let curr = entity;
            let depth = 0;
            while(depth < MAX_VISIBILITY_DEPTH) {
              depth++;
              const parents = game.world.targets(curr, ChildOf);
              if(parents.length === 0) break;
              const parent = parents[0]!;
              if(visVisited.has(parent)) break;
              visVisited.add(parent);
              if(game.world._locateEntity(parent, scratchLoc) && scratchLoc.arch) {
                const pVisCols = scratchLoc.arch.columns.get(Visibility.id);
                if(pVisCols) {
                  const pMode = (pVisCols.mode as VisibilityMode[])[scratchLoc.row]!;
                  if(pMode === "hidden") {
                    visible = false;
                    break;
                  }
                  if(pMode === "visible") {
                    visible = true;
                    break;
                  }
                }
              }
              curr = parent;
            }
            if(iv.visible !== visible) iv.visible = visible;
          }
        }
      ).named("RenderFeature::visibility")
    );

    const meshUploads = new AssetUploads<MeshData, RenderBackend>(
      meshStore,
      (backend, handle, data) => backend.uploadMesh(handle, data),
      (backend, handle) => backend.deleteMesh?.(handle)
    );
    const textureUploads = new AssetUploads<TextureData, RenderBackend>(
      textureStore,
      (backend, handle, data) => backend.uploadTexture(handle, data),
      (backend, handle) => backend.deleteTexture?.(handle)
    );
    const shaders = new AssetUploads<ShaderData, RenderBackend>(
      assets.ensureStore(Shader),
      (backend, handle, data) => backend.uploadShader?.(handle, data),
      (backend, handle) => backend.deleteShader?.(handle)
    );
    const storage = new AssetUploads<Uint8Array, RenderBackend>(
      assets.ensureStore(StorageBuffer),
      (backend, handle, data) => backend.uploadStorage?.(handle, data),
      (backend, handle) => backend.deleteStorage?.(handle)
    );
    // Sync AtlasSprite -> Sprite (texture + uvRect) in PostUpdate
    game.addSystem(
      PostUpdate,
      system(
        {
          atlases: Assets(SpriteAtlas),
          atlasSprites: query({ atlasSprite: AtlasSprite, sprite: mut(Sprite) })
        },
        ({ atlases, atlasSprites }) => {
          for(const { atlasSprite, sprite } of atlasSprites) {
            const atlas = atlases.get(atlasSprite.atlas);
            if(!atlas) continue;
            const region = getAtlasRegion(atlas, atlasSprite.region);
            if(!region) continue;
            if(sprite.texture !== atlas.texture) {
              sprite.texture = atlas.texture;
            }
            const uv = region.uvRect;
            if(
              sprite.uvRect.x !== uv.x ||
              sprite.uvRect.y !== uv.y ||
              sprite.uvRect.z !== uv.z ||
              sprite.uvRect.w !== uv.w
            ) {
              sprite.uvRect.set(uv.x, uv.y, uv.z, uv.w);
            }
          }
        }
      ).named("RenderFeature::syncAtlasSprites")
    );

    // Particle simulation state & PostUpdate simulation system (after TransformPropagateSet)
    let particleTexture: Handle<TextureData> | undefined;
    const particlePools = new Map<Entity, ParticlePool>();
    const activeParticleSnapshots = new Map<Entity, { readonly snapshot: ParticleEmitterSnapshot, readonly visible: boolean }>();

    game.addSystem(
      PostUpdate,
      system(
        {
          time: Time,
          pStats: mut(ParticleStats),
          emitters: query({ em: mut(ParticleEmitter), gt: GlobalTransform, vis: InheritedVisibility })
        },
        ({ time, pStats, emitters }) => {
          const dt = time.delta;
          activeParticleSnapshots.clear();
          const liveEntities = new Set<Entity>();
          let totalParticles = 0;

          for(const { $entity: entity, em, gt, vis } of emitters) {
            liveEntities.add(entity);
            let pool = particlePools.get(entity);
            if(!pool) {
              const seed = em.seed !== 0 ? em.seed : (((entity as number) * 2654435761) >>> 0);
              pool = new ParticlePool(em.maxParticles, seed);
              particlePools.set(entity, pool);
            }

            const snap: ParticleEmitterSnapshot = {
              mode: em.mode,
              simulationSpace: em.simulationSpace,
              billboard: em.billboard,
              blend: em.blend,
              playing: em.playing,
              loop: em.loop,
              duration: em.duration,
              maxParticles: em.maxParticles,
              rate: em.rate,
              bursts: em.bursts,
              pendingBurst: em.pendingBurst,
              lifetimeMin: em.lifetimeMin,
              lifetimeMax: em.lifetimeMax,
              speedMin: em.speedMin,
              speedMax: em.speedMax,
              sizeMin: em.sizeMin,
              sizeMax: em.sizeMax,
              rotationMin: em.rotationMin,
              rotationMax: em.rotationMax,
              angularVelocityMin: em.angularVelocityMin,
              angularVelocityMax: em.angularVelocityMax,
              shape: em.shape,
              gravityX: em.gravity.x,
              gravityY: em.gravity.y,
              gravityZ: em.gravity.z,
              drag: em.drag,
              startColor: em.startColor.toColor(),
              endColor: em.endColor.toColor(),
              colorOverLifetime: em.colorOverLifetime,
              sizeOverLifetime: em.sizeOverLifetime,
              texture: em.texture || (particleTexture ??= assets.add(Texture, createParticleTexture())),
              uvRect: new Vec4(em.uvRect.x, em.uvRect.y, em.uvRect.z, em.uvRect.w),
              seed: em.seed,
              worldMatrix: gt.matrix.toMat4(),
              layers: readRenderLayers(entity, DEFAULT_ENTITY_LAYERS)
            };

            if(em.pendingBurst !== 0) {
              em.pendingBurst = 0;
            }
            pool.step(snap, dt);
            totalParticles += pool.count;
            activeParticleSnapshots.set(entity, { snapshot: snap, visible: vis.visible });
          }

          if(particlePools.size > liveEntities.size) {
            for(const key of particlePools.keys()) {
              if(!liveEntities.has(key)) particlePools.delete(key);
            }
          }

          pStats.activeEmitters = liveEntities.size;
          pStats.activeParticles = totalParticles;
        }
      ).after(TransformPropagateSet).named("RenderFeature::simulateParticles")
    );

    // Tilemap chunk mesh cache (per entity)
    const TILEMAP_MESH_ID_BASE = 0xd0000001;
    let nextTilemapMeshId = TILEMAP_MESH_ID_BASE;
    let tilemapBackend: RenderBackend | null = null;
    interface CachedTilemapEntry {
      tilemapHandle: Handle<TilemapData>,
      version: number,
      atlasHandle: Handle<SpriteAtlasData>,
      originYUp: boolean,
      chunks: Array<{ readonly meshHandle: Handle<MeshData>, readonly chunk: TilemapChunkMesh }>
    }
    const tilemapCache = new Map<Entity, CachedTilemapEntry>();

    function releaseTilemapEntry(backend: RenderBackend | null, entry: CachedTilemapEntry): void {
      if(!backend?.deleteMesh) return;
      for(let i = 0; i < entry.chunks.length; i++) {
        backend.deleteMesh(entry.chunks[i]!.meshHandle);
      }
    }

    game.onDestroy(() => {
      for(const entry of tilemapCache.values()) {
        releaseTilemapEntry(tilemapBackend, entry);
      }
      tilemapCache.clear();
      particlePools.clear();
      activeParticleSnapshots.clear();
    });

    game.onDestroy(() => shaders.destroy());
    game.onDestroy(() => storage.destroy());
    game.onDestroy(() => meshUploads.destroy());
    game.onDestroy(() => textureUploads.destroy());

    const cameraFrustums: Frustum[] = [];
    function getCameraFrustum(index: number): Frustum {
      while(cameraFrustums.length <= index) {
        cameraFrustums.push(new Frustum());
      }
      return cameraFrustums[index]!;
    }

    const scratch = new MeshScratch();
    const packedMaterialTable = new PackedMaterialTable();
    const packedMeshScratch = new PackedMeshScratch();
    const spriteScratch = new SpriteScratch();
    const scratchModelMat = new Mat4();
    function compareOpaque(a: ExtractedMeshDraw, b: ExtractedMeshDraw) {
      return Number(!!a.material.custom) - Number(!!b.material.custom)
        || Number(!!a.material.doubleSided) - Number(!!b.material.doubleSided)
        || a.meshHandle - b.meshHandle
        || (a.materialHandle ?? 0) - (b.materialHandle ?? 0)
        || Number(a.receiveShadows) - Number(b.receiveShadows)
        || Number(a.castShadows) - Number(b.castShadows);
    }

    const history = new TemporalHistory();
    interface MutableMeshDraw {
      entity?: Entity,
      tint: Color,
      materialHandle: number,
      meshHandle: ExtractedMeshDraw["meshHandle"],
      material: ExtractedMeshDraw["material"],
      modelMatrix: Mat4,
      worldPosition: Vec3,
      worldBoundsCenter: Vec3,
      cameraMask?: number,
      skinMatrices?: Float32Array,
      worldBoundsRadius: number,
      layers: number,
      castShadows: boolean,
      receiveShadows: boolean
    }
    const drawPool: MutableMeshDraw[] = [];
    let drawPoolUsed = 0;

    function allocMeshDraw(): MutableMeshDraw {
      if(drawPoolUsed < drawPool.length) {
        return drawPool[drawPoolUsed++]!;
      }
      const entry: MutableMeshDraw = {
        meshHandle: 0 as ExtractedMeshDraw["meshHandle"],
        materialHandle: 0,
        material: FALLBACK_MATERIAL,
        tint: new Color(),
        modelMatrix: new Mat4(),
        worldPosition: new Vec3(),
        worldBoundsCenter: new Vec3(),
        worldBoundsRadius: 0,
        layers: DEFAULT_ENTITY_LAYERS,
        castShadows: false,
        receiveShadows: false
      };
      drawPool.push(entry);
      drawPoolUsed++;
      return entry;
    }

    interface SpriteChunkCols {
      readonly count: number,
      readonly matrices: Float32Array,
      readonly visible: Uint8Array,
      readonly textures: Uint32Array,
      readonly colors: Float32Array,
      readonly widths: Float32Array,
      readonly heights: Float32Array,
      readonly anchors: Float32Array,
      readonly uvRects: Float32Array,
      readonly flipX: Uint8Array,
      readonly flipY: Uint8Array,
      readonly layers: Uint32Array | null
    }

    function extractSpriteDraw(chunk: SpriteChunkCols, row: number, layers: number): ExtractedSpriteDraw {
      const mOff = row * 16;
      const modelMatrix = new Mat4();
      const dst = modelMatrix.data;
      const src = chunk.matrices;
      for(let j = 0; j < 16; j++) dst[j] = src[mOff + j]!;
      const cOff = row * 4;
      const aOff = row * 2;
      const uOff = row * 4;
      return {
        textureHandle: chunk.textures[row]! as Handle<TextureData>,
        modelMatrix,
        z: dst[14]!,
        color: Color.linear(chunk.colors[cOff]!, chunk.colors[cOff + 1]!, chunk.colors[cOff + 2]!, chunk.colors[cOff + 3]!),
        width: chunk.widths[row]!,
        height: chunk.heights[row]!,
        anchor: new Vec2(chunk.anchors[aOff]!, chunk.anchors[aOff + 1]!),
        uvRect: new Vec4(chunk.uvRects[uOff]!, chunk.uvRects[uOff + 1]!, chunk.uvRects[uOff + 2]!, chunk.uvRects[uOff + 3]!),
        flipX: chunk.flipX[row]! !== 0,
        flipY: chunk.flipY[row]! !== 0,
        layers
      };
    }

    // Extract -> Prepare -> RenderGraph -> Present in Render schedule
    game.addSystem(
      Render,
      system(
        {
          platform: PlatformResource,
          time: Time,
          meshes: Assets(Mesh),
          materials: Assets(Material),
          textures: Assets(Texture),
          atlases: Assets(SpriteAtlas),
          tilemaps: Assets(Tilemap),
          ambient: AmbientLight,
          backend: RenderBackendResource,
          renderGraph: RenderGraphResource,
          stats: mut(RenderStats),
          gizmoSource: GizmoSourceResource,
          uiOverlaySource: UiOverlaySourceResource,
          cameras3d: query({ cam: Camera3D, gt: GlobalTransform }),
          cameras2d: query({ cam: Camera2D, gt: GlobalTransform }),
          meshEntities: query({ m: Mesh3D, mat: MeshMaterial, gt: GlobalTransform, vis: InheritedVisibility, layers: optional(RenderLayers), skin: optional(Skin) }),
          tilemapEntities: query({ tm: Tilemap2D, gt: GlobalTransform, vis: InheritedVisibility }),
          spriteEntities: query({ s: Sprite, gt: GlobalTransform, vis: InheritedVisibility, layers: optional(RenderLayers) }),
          dirLights: query({ l: DirectionalLight, gt: GlobalTransform }),
          ptLights: query({ l: PointLight, gt: GlobalTransform }),
          spotLights: query({ l: SpotLight, gt: GlobalTransform })
        },
        ({
          platform,
          time,
          meshes,
          materials,
          textures,
          atlases,
          tilemaps,
          ambient,
          renderGraph,
          stats,
          gizmoSource,
          uiOverlaySource,
          cameras3d,
          cameras2d,
          meshEntities,
          tilemapEntities,
          spriteEntities,
          dirLights,
          ptLights,
          spotLights
        }) => {
          const backend = game.world.requireResource(RenderBackendResource);
          // 1. Upload new, modified or previously failed resources.
          shaders.sync(backend);
          storage.sync(backend);
          const batch = !!backend.endUploads && !!backend.beginUploads?.();
          let ready = false;
          try {
            meshUploads.sync(backend, batch);
            textureUploads.sync(backend, batch);
            ready = true;
          } finally {
            if(batch) {
              const committed = !!backend.endUploads?.(ready);
              meshUploads.finish(committed);
              textureUploads.finish(committed);
            }
          }
          materials.clearDirty();

          // 2. Extract active cameras (3D + 2D), RenderLayers, and Post-FX components
          const windowAspect =
            platform.windowing.height > 0
              ? platform.windowing.width / platform.windowing.height
              : 16 / 9;

          const cameras: ExtractedCamera[] = [];
          for(const { $entity: entity, cam, gt } of cameras3d) {
            if(!cam.active) continue;
            const target = cam.target ? textures.get(cam.target) : undefined;
            if(cam.target && !target?.renderTarget) continue;
            const aspect = target ? target.width / target.height : windowAspect;
            const worldMat = gt.matrix.toMat4();
            const viewMat = worldMat.invert() ?? Mat4.identity();
            const isOrtho = cam.projectionType === "orthographic";
            const projMat = isOrtho
              ? Mat4.orthographic(
                -cam.orthoScale * aspect,
                cam.orthoScale * aspect,
                -cam.orthoScale,
                cam.orthoScale,
                cam.near,
                cam.far
              )
              : Mat4.perspective(cam.fovY, aspect, cam.near, cam.far);
            const vp = projMat.multiply(viewMat);
            const pos = new Vec3(worldMat.data[12]!, worldMat.data[13]!, worldMat.data[14]!);
            const layers = readRenderLayers(entity, DEFAULT_ENTITY_LAYERS);
            const postFx = readCameraPostFx(entity, "aces");
            const fog = game.world.get(entity, Fog);
            cameras.push({
              entity,
              kind: "3d",
              fog: fog && {
                mode: fog.mode,
                color: fog.color.toColor(),
                start: fog.start,
                end: fog.end,
                density: fog.density
              },
              target: cam.target,
              msaa: cam.msaa,
              environment: cam.environment,
              environmentIntensity: cam.environmentIntensity,
              skybox: cam.skybox,
              upscaling: cam.upscaling,
              renderScale: cam.renderScale,
              shadowDistance: cam.shadowDistance,
              order: cam.order,
              viewMatrix: viewMat,
              projectionMatrix: projMat,
              viewProjectionMatrix: vp,
              position: pos,
              clearColor: cam.clearColor.toColor(),
              layers,
              near: cam.near,
              far: cam.far,
              fovY: isOrtho ? undefined : cam.fovY,
              orthoScale: isOrtho ? cam.orthoScale : undefined,
              aspect,
              bloom: postFx.bloom,
              colorGrading: postFx.colorGrading,
              fxaa: game.world.has(entity, Fxaa),
              tonemapping: postFx.tonemapping
            });
          }

          for(const { $entity: entity, cam, gt } of cameras2d) {
            if(!cam.active) continue;
            const target = cam.target ? textures.get(cam.target) : undefined;
            if(cam.target && !target?.renderTarget) continue;
            const aspect = target ? target.width / target.height : windowAspect;
            const worldMat = gt.matrix.toMat4();
            const viewMat = worldMat.invert() ?? Mat4.identity();
            const halfW = ((target?.width ?? platform.windowing.width) * 0.5) / Math.max(0.001, cam.zoom);
            const halfH = ((target?.height ?? platform.windowing.height) * 0.5) / Math.max(0.001, cam.zoom);
            const projMat = Mat4.orthographic(-halfW, halfW, -halfH, halfH, cam.near, cam.far);
            const vp = projMat.multiply(viewMat);
            const pos = new Vec3(worldMat.data[12]!, worldMat.data[13]!, worldMat.data[14]!);
            const layers = readRenderLayers(entity, DEFAULT_ENTITY_LAYERS);
            const postFx = readCameraPostFx(entity, "none");
            cameras.push({
              entity,
              kind: "2d",
              target: cam.target,
              msaa: cam.msaa,
              order: cam.order,
              viewMatrix: viewMat,
              projectionMatrix: projMat,
              viewProjectionMatrix: vp,
              position: pos,
              clearColor: cam.clearColor.toColor(),
              layers,
              near: cam.near,
              far: cam.far,
              zoom: cam.zoom,
              aspect,
              bloom: postFx.bloom,
              colorGrading: postFx.colorGrading,
              fxaa: game.world.has(entity, Fxaa),
              tonemapping: postFx.tonemapping
            });
          }

          renderGraph.orderCameras(cameras);

          for(let ci = 0; ci < cameras.length; ci++) {
            Frustum.fromViewProjectionInto(cameras[ci]!.viewProjectionMatrix, getCameraFrustum(ci));
          }

          // 3. Extract visible mesh candidates with world-transformed AABB center & radius
          drawPoolUsed = 0;
          const candidateMeshes: MutableMeshDraw[] = [];

          const host = getNativeHostGlobal();
          const extractPackedMeshesNative = host?.extractPackedMeshes;
          const sortPackedMeshesNative = host?.sortPackedMeshes;
          const extractMeshesNative = cameras.length <= 32 ? host?.extractMeshes : undefined;
          const usePackedMeshes = cameras.length > 0
            && cameras.length <= 32
            && extractPackedMeshesNative !== undefined
            && sortPackedMeshesNative !== undefined
            && extractMeshesNative !== undefined
            && backend instanceof NativeGpuRenderBackend
            && backend.supportsPackedMeshes;

          type CameraSamplingInfo = {
            readonly taa?: { readonly historyWeight: number, readonly sharpness: number },
            readonly sampling?: {
              readonly debugView: "depth" | "motion" | "off" | "reactive",
              readonly jitterScale: number,
              readonly sequenceLength: number,
              readonly reset: number
            }
          };
          const cameraSamplingInfo: CameraSamplingInfo[] = [];
          let packedCameraMask = 0;
          if(cameras.length > 0) {
            for(let ci = 0; ci < cameras.length; ci++) {
              const cam = cameras[ci]!;
              const debug = cam.kind === "3d" && cam.entity !== undefined ? game.world.get(cam.entity, TemporalSampling) : undefined;
              const taa = cam.kind === "3d" && cam.entity !== undefined && (!debug || debug.debugView === "off")
                ? game.world.get(cam.entity, TAA)
                : undefined;
              const sampling = taa ? {
                debugView: "off" as const,
                jitterScale: taa.jitterScale,
                sequenceLength: taa.sequenceLength,
                reset: taa.reset
              } : debug;
              cameraSamplingInfo.push({
                taa: taa ? { historyWeight: taa.historyWeight, sharpness: taa.sharpness } : undefined,
                sampling
              });
              if(!sampling) packedCameraMask |= (1 << ci);
            }
          }

          let packedVisibleMeshes = 0;
          const packedOpaqueByCam: Array<PackedMeshBatch | undefined> = [];

          function extractChunkWithLegacy(
            count: number,
            entities: ArrayLike<number>,
            casts: boolean,
            receives: boolean,
            matrices: Float32Array,
            visible: Uint8Array,
            ids: Uint32Array,
            tints: Float32Array,
            materialIds: Uint32Array,
            layers: Uint32Array | undefined,
            poses: Array<Float32Array | null> | undefined,
            extractFn: NonNullable<typeof extractMeshesNative>
          ): void {
            scratch.gather(count, ids, layers, meshes, poses);
            const { rows, bounds, planes, cameraLayers } = scratch;
            const n = extractFn(count, casts, matrices, bounds, planes, visible, rows, cameraLayers);
            for(let i = 0; i < n; i++) {
              const row = rows[i * 2]!;
              const offset = row * 16;
              const draw = allocMeshDraw();
              draw.entity = entities[row] as Entity;
              draw.meshHandle = ids[row] as Handle<MeshData>;
              const t = row * 4;
              draw.tint.set(tints[t]!, tints[t + 1]!, tints[t + 2]!, tints[t + 3]!);
              draw.materialHandle = materialIds[row]!;
              draw.material = materials.get(draw.materialHandle as Handle<StandardMaterialData>) ?? FALLBACK_MATERIAL;
              draw.skinMatrices = poses?.[row] ?? undefined;
              draw.cameraMask = rows[i * 2 + 1]!;
              for(let j = 0; j < 16; j++) draw.modelMatrix.data[j] = matrices[offset + j]!;
              draw.worldPosition.set(matrices[offset + 12]!, matrices[offset + 13]!, matrices[offset + 14]!);
              draw.worldBoundsCenter.set(bounds[row * 4]!, bounds[row * 4 + 1]!, bounds[row * 4 + 2]!);
              draw.worldBoundsRadius = bounds[row * 4 + 3]!;
              draw.layers = layers?.[row] ?? DEFAULT_ENTITY_LAYERS;
              draw.castShadows = casts && !draw.material.custom;
              draw.receiveShadows = receives;
              candidateMeshes.push(draw);
            }
          }

          const extract = !usePackedMeshes ? extractMeshesNative : undefined;
          if(usePackedMeshes) {
            interface PackedMeshChunkInfo {
              readonly count: number,
              readonly entities: ArrayLike<number>,
              readonly casts: boolean,
              readonly receives: boolean,
              readonly matrices: Float32Array,
              readonly visible: Uint8Array,
              readonly ids: Uint32Array,
              readonly tints: Float32Array,
              readonly materialIds: Uint32Array,
              readonly layers: Uint32Array | null,
              readonly wbOffset: number
            }

            scratch.prepare(cameras, cameraFrustums);
            packedMaterialTable.sync(materials, FALLBACK_MATERIAL);
            packedMeshScratch.syncMeshes(meshes);
            packedMeshScratch.reset();

            const packedChunks: PackedMeshChunkInfo[] = [];
            let totalMeshRows = 0;
            let maxChunkRows = 0;
            for(const { columns, count, entities } of meshEntities.chunks()) {
              if(count === 0) continue;
              const casts = game.world.has(entities[0] as Entity, CastShadows);
              const receives = game.world.has(entities[0] as Entity, ReceiveShadows);
              const matrices = columns.gt!.matrix as Float32Array;
              const visible = columns.vis!.visible as Uint8Array;
              const ids = columns.m!.mesh as Uint32Array;
              const tints = columns.mat!.tint as Float32Array;
              const materialIds = columns.mat!.material as Uint32Array;
              const layers = columns.layers?.mask as Uint32Array | undefined;
              const poses = columns.skin?.matrices as Array<Float32Array | null> | undefined;
              if(poses !== undefined) {
                // Skinned archetypes stay on the legacy per-row gather path so unskinned chunks do zero JS row work.
                extractChunkWithLegacy(count, entities, casts, receives, matrices, visible, ids, tints, materialIds, layers, poses, extractMeshesNative!);
                continue;
              }
              packedChunks.push({
                count,
                entities,
                casts,
                receives,
                matrices,
                visible,
                ids,
                tints,
                materialIds,
                layers: layers ?? null,
                wbOffset: totalMeshRows
              });
              totalMeshRows += count;
              if(count > maxChunkRows) maxChunkRows = count;
            }

            if(totalMeshRows > 0) {
              packedMeshScratch.ensureChunks(totalMeshRows, maxChunkRows);

              const materialCount = packedMaterialTable.count;
              const materialFloats = packedMaterialTable.floats.subarray(0, materialCount * 24);
              const materialMeta = packedMaterialTable.meta.subarray(0, materialCount * 2);
              const meshTableHandles = packedMeshScratch.meshTableHandles;
              const meshTableBounds = packedMeshScratch.meshTableBounds;
              const matTableHandles = packedMaterialTable.slotHandles;
              const matTableIndices = packedMaterialTable.slotIndices;
              const outCounts = packedMeshScratch.outCounts;
              const fallbackRows = packedMeshScratch.fallbackRows;

              // Pass 0 resolves slot tables in C, transforms bounds to world space, emits all fallback rows across cameras, and packs cam 0 if non-temporal.
              const packCam0 = (packedCameraMask & 1) !== 0;
              const base0 = packCam0 ? packedMeshScratch.ensurePass(totalMeshRows) : 0;
              const passFloats0 = packCam0 ? packedMeshScratch.floats.subarray(base0 * 20) : EMPTY_F32;
              const passMeta0 = packCam0 ? packedMeshScratch.meta.subarray(base0 * 3) : EMPTY_U32;
              let passCount0 = 0;

              for(let chi = 0; chi < packedChunks.length; chi++) {
                const ch = packedChunks[chi]!;
                const worldBounds = packedMeshScratch.worldBounds.subarray(ch.wbOffset * 4, (ch.wbOffset + ch.count) * 4);
                extractPackedMeshesNative!(
                  ch.count,
                  ch.casts,
                  ch.receives,
                  ch.matrices,
                  worldBounds,
                  ch.visible,
                  ch.ids,
                  ch.tints,
                  ch.materialIds,
                  materialMeta,
                  ch.layers,
                  scratch.planes,
                  scratch.cameraLayers,
                  0,
                  1, // emitFallback = true, boundsAreWorld = false
                  packedCameraMask,
                  passCount0,
                  passFloats0,
                  passMeta0,
                  fallbackRows,
                  outCounts,
                  meshTableHandles,
                  meshTableBounds,
                  matTableHandles,
                  matTableIndices
                );
                passCount0 = outCounts[0]!;
                const fbCount = outCounts[1]!;
                packedVisibleMeshes += outCounts[2]!;
                for(let i = 0; i < fbCount; i++) {
                  const row = fallbackRows[i * 2]!;
                  const offset = row * 16;
                  const draw = allocMeshDraw();
                  draw.entity = ch.entities[row] as Entity;
                  draw.meshHandle = ch.ids[row] as Handle<MeshData>;
                  const t = row * 4;
                  draw.tint.set(ch.tints[t]!, ch.tints[t + 1]!, ch.tints[t + 2]!, ch.tints[t + 3]!);
                  draw.materialHandle = ch.materialIds[row]!;
                  draw.material = materials.get(draw.materialHandle as Handle<StandardMaterialData>) ?? FALLBACK_MATERIAL;
                  draw.skinMatrices = undefined;
                  draw.cameraMask = fallbackRows[i * 2 + 1]!;
                  for(let j = 0; j < 16; j++) draw.modelMatrix.data[j] = ch.matrices[offset + j]!;
                  draw.worldPosition.set(ch.matrices[offset + 12]!, ch.matrices[offset + 13]!, ch.matrices[offset + 14]!);
                  draw.worldBoundsCenter.set(worldBounds[row * 4]!, worldBounds[row * 4 + 1]!, worldBounds[row * 4 + 2]!);
                  draw.worldBoundsRadius = worldBounds[row * 4 + 3]!;
                  draw.layers = ch.layers?.[row] ?? DEFAULT_ENTITY_LAYERS;
                  draw.castShadows = ch.casts && !draw.material.custom;
                  draw.receiveShadows = ch.receives;
                  candidateMeshes.push(draw);
                }
              }

              if(packCam0) {
                if(passCount0 > 1) {
                  sortPackedMeshesNative!(
                    passCount0,
                    passFloats0.subarray(0, passCount0 * 20),
                    passMeta0.subarray(0, passCount0 * 3)
                  );
                }
                packedMeshScratch.commit(passCount0);
                if(passCount0 > 0) {
                  packedOpaqueByCam[0] = {
                    count: passCount0,
                    floats: passFloats0.subarray(0, passCount0 * 20),
                    meta: passMeta0.subarray(0, passCount0 * 3),
                    materialCount,
                    materialFloats,
                    materialMeta
                  };
                }
              }

              // Remaining non-temporal cameras reuse transformed world bounds and skip fallback rows.
              for(let ci = 1; ci < cameras.length; ci++) {
                if((packedCameraMask & (1 << ci)) === 0) continue;
                const base = packedMeshScratch.ensurePass(totalMeshRows);
                const passFloats = packedMeshScratch.floats.subarray(base * 20);
                const passMeta = packedMeshScratch.meta.subarray(base * 3);
                let passCount = 0;
                for(let chi = 0; chi < packedChunks.length; chi++) {
                  const ch = packedChunks[chi]!;
                  if(ch.casts) continue;
                  const worldBounds = packedMeshScratch.worldBounds.subarray(ch.wbOffset * 4, (ch.wbOffset + ch.count) * 4);
                  extractPackedMeshesNative!(
                    ch.count,
                    false,
                    ch.receives,
                    ch.matrices,
                    worldBounds,
                    ch.visible,
                    ch.ids,
                    ch.tints,
                    ch.materialIds,
                    materialMeta,
                    ch.layers,
                    scratch.planes,
                    scratch.cameraLayers,
                    ci,
                    2, // emitFallback = false, boundsAreWorld = true
                    packedCameraMask,
                    passCount,
                    passFloats,
                    passMeta,
                    null,
                    outCounts,
                    null,
                    null,
                    matTableHandles,
                    matTableIndices
                  );
                  passCount = outCounts[0]!;
                }
                if(passCount > 1) {
                  sortPackedMeshesNative!(
                    passCount,
                    passFloats.subarray(0, passCount * 20),
                    passMeta.subarray(0, passCount * 3)
                  );
                }
                packedMeshScratch.commit(passCount);
                if(passCount > 0) {
                  packedOpaqueByCam[ci] = {
                    count: passCount,
                    floats: passFloats.subarray(0, passCount * 20),
                    meta: passMeta.subarray(0, passCount * 3),
                    materialCount,
                    materialFloats,
                    materialMeta
                  };
                }
              }
            }
          } else if(extract) {
            scratch.prepare(cameras, cameraFrustums);
            for(const { columns, count, entities } of meshEntities.chunks()) {
              const matrices = columns.gt!.matrix as Float32Array;
              const ids = columns.m!.mesh as Uint32Array;
              const tints = columns.mat!.tint as Float32Array;
              const materialIds = columns.mat!.material as Uint32Array;
              const layers = columns.layers?.mask as Uint32Array | undefined;
              const casts = game.world.has(entities[0] as Entity, CastShadows);
              const receives = game.world.has(entities[0] as Entity, ReceiveShadows);
              const poses = columns.skin?.matrices as Array<Float32Array | null> | undefined;
              extractChunkWithLegacy(count, entities, casts, receives, matrices, columns.vis!.visible as Uint8Array, ids, tints, materialIds, layers, poses, extract);
            }
          }

          const fallbackMeshes = usePackedMeshes || extract ? [] : meshEntities;
          for(const { $entity: entity, m, mat, gt, vis, skin } of fallbackMeshes) {
            if(!vis.visible) continue;
            const meshHandle = m.mesh;
            const meshData = meshes.get(meshHandle);
            if(!meshData) continue;

            gt.matrix.toMat4(scratchModelMat);
            const rawBuf = scratchModelMat.data;
            const m0 = rawBuf[0]!, m1 = rawBuf[1]!, m2 = rawBuf[2]!;
            const m4 = rawBuf[4]!, m5 = rawBuf[5]!, m6 = rawBuf[6]!;
            const m8 = rawBuf[8]!, m9 = rawBuf[9]!, m10 = rawBuf[10]!;
            const wx = rawBuf[12]!;
            const wy = rawBuf[13]!;
            const wz = rawBuf[14]!;

            const cx = meshData.boundsCenter
              ? meshData.boundsCenter.x
              : (meshData.bounds.min.x + meshData.bounds.max.x) * 0.5;
            const cy = meshData.boundsCenter
              ? meshData.boundsCenter.y
              : (meshData.bounds.min.y + meshData.bounds.max.y) * 0.5;
            const cz = meshData.boundsCenter
              ? meshData.boundsCenter.z
              : (meshData.bounds.min.z + meshData.bounds.max.z) * 0.5;

            const wcx = m0 * cx + m4 * cy + m8 * cz + wx;
            const wcy = m1 * cx + m5 * cy + m9 * cz + wy;
            const wcz = m2 * cx + m6 * cy + m10 * cz + wz;

            let localRadius = meshData.boundsRadius;
            if(localRadius === undefined) {
              const hx = (meshData.bounds.max.x - meshData.bounds.min.x) * 0.5;
              const hy = (meshData.bounds.max.y - meshData.bounds.min.y) * 0.5;
              const hz = (meshData.bounds.max.z - meshData.bounds.min.z) * 0.5;
              localRadius = Math.sqrt(hx * hx + hy * hy + hz * hz);
            }
            const sx2 = m0 * m0 + m1 * m1 + m2 * m2;
            const sy2 = m4 * m4 + m5 * m5 + m6 * m6;
            const sz2 = m8 * m8 + m9 * m9 + m10 * m10;
            const maxScaleSq = sx2 > sy2 ? (sx2 > sz2 ? sx2 : sz2) : (sy2 > sz2 ? sy2 : sz2);
            if(skin?.matrices) localRadius = skinRadius(skin.matrices, cx, cy, cz, localRadius);
            const worldRadius = localRadius * Math.sqrt(maxScaleSq);

            const material = materials.get(mat.material) ?? FALLBACK_MATERIAL;
            const draw = allocMeshDraw();
            draw.entity = entity;
            draw.skinMatrices = skin?.matrices ?? undefined;
            draw.cameraMask = undefined;
            draw.meshHandle = meshHandle;
            draw.materialHandle = mat.material;
            draw.tint.set(mat.tint.r, mat.tint.g, mat.tint.b, mat.tint.a);
            draw.material = material;
            draw.modelMatrix.data.set(rawBuf);
            draw.worldPosition.set(wx, wy, wz);
            draw.worldBoundsCenter.set(wcx, wcy, wcz);
            draw.worldBoundsRadius = worldRadius;
            draw.layers = readRenderLayers(entity, DEFAULT_ENTITY_LAYERS);
            draw.castShadows = !material.custom && game.world.has(entity, CastShadows);
            draw.receiveShadows = game.world.has(entity, ReceiveShadows);
            candidateMeshes.push(draw);
          }

          // 3b. Extract visible 2D Tilemap chunk meshes (cached + frustum-culled per chunk)
          if(tilemapBackend !== backend) {
            for(const entry of tilemapCache.values()) {
              releaseTilemapEntry(tilemapBackend, entry);
            }
            tilemapCache.clear();
            tilemapBackend = backend;
          }
          const liveTilemapEntities = new Set<Entity>();
          for(const { $entity: entity, tm, gt, vis } of tilemapEntities) {
            liveTilemapEntities.add(entity);
            const tilemapData = tilemaps.get(tm.tilemap);
            const atlasData = atlases.get(tm.atlas);
            if(!tilemapData || !atlasData) continue;

            let cached = tilemapCache.get(entity);
            if(
              !cached ||
              cached.tilemapHandle !== tm.tilemap ||
              cached.version !== tilemapData.version ||
              cached.atlasHandle !== tm.atlas ||
              cached.originYUp !== tm.originYUp
            ) {
              if(cached) releaseTilemapEntry(backend, cached);
              const builtChunks = buildTilemapChunkMeshes(tilemapData, atlasData, { originYUp: tm.originYUp });
              const uploadedChunks: Array<{ readonly meshHandle: Handle<MeshData>, readonly chunk: TilemapChunkMesh }> = [];
              for(let c = 0; c < builtChunks.length; c++) {
                const ch = builtChunks[c]!;
                const mh = (nextTilemapMeshId++) as Handle<MeshData>;
                if(nextTilemapMeshId >= 0xdffffff0) nextTilemapMeshId = TILEMAP_MESH_ID_BASE;
                backend.uploadMesh(mh, ch.mesh);
                uploadedChunks.push({ meshHandle: mh, chunk: ch });
              }
              cached = {
                tilemapHandle: tm.tilemap,
                version: tilemapData.version,
                atlasHandle: tm.atlas,
                originYUp: tm.originYUp,
                chunks: uploadedChunks
              };
              tilemapCache.set(entity, cached);
            }

            if(!vis.visible || cached.chunks.length === 0) continue;

            const rawBuf = gt.matrix.toMat4().data;
            const m0 = rawBuf[0]!, m1 = rawBuf[1]!, m2 = rawBuf[2]!;
            const m4 = rawBuf[4]!, m5 = rawBuf[5]!, m6 = rawBuf[6]!;
            const m8 = rawBuf[8]!, m9 = rawBuf[9]!, m10 = rawBuf[10]!;
            const wx = rawBuf[12]!, wy = rawBuf[13]!, wz = rawBuf[14]!;
            const sx = Math.hypot(m0, m1, m2);
            const sy = Math.hypot(m4, m5, m6);
            const sz = Math.hypot(m8, m9, m10);
            const maxScale = Math.max(sx, sy, sz);
            const layers = readRenderLayers(entity, DEFAULT_ENTITY_LAYERS);

            for(let c = 0; c < cached.chunks.length; c++) {
              const { meshHandle, chunk } = cached.chunks[c]!;
              const lcx = chunk.mesh.boundsCenter?.x ?? 0;
              const lcy = chunk.mesh.boundsCenter?.y ?? 0;
              const lcz = chunk.mesh.boundsCenter?.z ?? 0;
              const wcx = m0 * lcx + m4 * lcy + m8 * lcz + wx;
              const wcy = m1 * lcx + m5 * lcy + m9 * lcz + wy;
              const wcz = m2 * lcx + m6 * lcy + m10 * lcz + wz;
              const draw = allocMeshDraw();
              draw.entity = undefined;
              draw.skinMatrices = undefined;
              draw.cameraMask = undefined;
              draw.meshHandle = meshHandle;
              draw.materialHandle = 0;
              draw.tint.set(1, 1, 1, 1);
              draw.material = StandardMaterial({
                baseColor: Color.linear(
                  tm.color.r * chunk.color.r,
                  tm.color.g * chunk.color.g,
                  tm.color.b * chunk.color.b,
                  tm.color.a * chunk.color.a
                ),
                baseColorTexture: atlasData.texture,
                unlit: true,
                doubleSided: true,
                alphaMode: "blend"
              });
              draw.modelMatrix.data.set(rawBuf);
              draw.worldPosition.set(wx, wy, wz);
              draw.worldBoundsCenter.set(wcx, wcy, wcz);
              draw.worldBoundsRadius = (chunk.mesh.boundsRadius ?? 1) * maxScale;
              draw.layers = layers;
              draw.castShadows = false;
              draw.receiveShadows = false;
              candidateMeshes.push(draw);
            }
          }
          if(tilemapCache.size > liveTilemapEntities.size) {
            for(const [entity, entry] of tilemapCache) {
              if(!liveTilemapEntities.has(entity)) {
                releaseTilemapEntry(backend, entry);
                tilemapCache.delete(entity);
              }
            }
          }

          // 4. Gather sprite archetype chunks for bulk extraction & per-camera frustum culling
          const spriteChunks: SpriteChunkCols[] = [];
          let totalSpriteRows = 0;
          for(const { columns, count } of spriteEntities.chunks()) {
            if(count === 0) continue;
            spriteChunks.push({
              count,
              matrices: columns.gt!.matrix as Float32Array,
              visible: columns.vis!.visible as Uint8Array,
              textures: columns.s!.texture as Uint32Array,
              colors: columns.s!.color as Float32Array,
              widths: columns.s!.width as Float32Array,
              heights: columns.s!.height as Float32Array,
              anchors: columns.s!.anchor as Float32Array,
              uvRects: columns.s!.uvRect as Float32Array,
              flipX: columns.s!.flipX as Uint8Array,
              flipY: columns.s!.flipY as Uint8Array,
              layers: (columns.layers?.mask as Uint32Array | undefined) ?? null
            });
            totalSpriteRows += count;
          }

          const extractSpritesNative = host?.extractSprites;
          const sortPackedSpritesNative = host?.sortPackedSprites;
          const usePackedSprites = cameras.length > 0
            && extractSpritesNative !== undefined
            && sortPackedSpritesNative !== undefined
            && backend instanceof NativeGpuRenderBackend
            && backend.supportsPackedSprites;

          // 5. Build independent per-camera passes with per-camera frustum culling, RenderLayers, and sorting
          const cameraPasses: ExtractedCameraPass[] = [];
          const opaqueMeshes: ExtractedMeshDraw[] = [];
          const transparentMeshes: ExtractedMeshDraw[] = [];
          const sprites: ExtractedSpriteDraw[] = [];

          if(cameras.length > 0) {
            const seenMeshes = new Set<MutableMeshDraw>();
            const seenSprites = !usePackedSprites && activeParticleSnapshots.size > 0 ? new Set<ExtractedSpriteDraw>() : null;
            const spriteDrawCache: Array<Array<ExtractedSpriteDraw | undefined>> | null = usePackedSprites
              ? null
              : spriteChunks.map(() => []);
            if(usePackedSprites) {
              spriteScratch.reset();
            }

            for(let ci = 0; ci < cameras.length; ci++) {
              const cam = cameras[ci]!;
              const camLayers = (cam.layers ?? DEFAULT_ENTITY_LAYERS) >>> 0;
              const frustum = getCameraFrustum(ci);
              const passOpaque: ExtractedMeshDraw[] = [];
              const passTransparent: ExtractedMeshDraw[] = [];
              const passShadowCasters: ExtractedMeshDraw[] = [];
              const passSprites: ExtractedSpriteDraw[] = [];
              let passPackedSprites: PackedSpriteBatch | undefined;

              for(let i = 0; i < candidateMeshes.length; i++) {
                const draw = candidateMeshes[i]!;
                if((draw.layers & camLayers) === 0) continue;
                if(draw.castShadows) {
                  passShadowCasters.push(draw);
                }
                const c = draw.worldBoundsCenter;
                if(draw.cameraMask === undefined ? !frustum.intersectsSphereXYZ(c.x, c.y, c.z, draw.worldBoundsRadius) : !(draw.cameraMask & (1 << ci))) {
                  continue;
                }
                if(isTransparent(draw.material.alphaMode)) {
                  passTransparent.push(draw);
                  if(!seenMeshes.has(draw)) {
                    seenMeshes.add(draw);
                    transparentMeshes.push(draw);
                  }
                } else {
                  passOpaque.push(draw);
                  if(!seenMeshes.has(draw)) {
                    seenMeshes.add(draw);
                    opaqueMeshes.push(draw);
                  }
                }
              }

              if(passOpaque.length > 1) {
                passOpaque.sort(compareOpaque);
              }

              if(passTransparent.length > 1) {
                const camPos = cam.position;
                passTransparent.sort((a, b) => {
                  const ac = a.worldBoundsCenter ?? a.worldPosition;
                  const bc = b.worldBoundsCenter ?? b.worldPosition;
                  return bc.distanceSq(camPos) - ac.distanceSq(camPos);
                });
              }

              let passParticleCap = 0;
              if(activeParticleSnapshots.size > 0) {
                for(const [entity, entry] of activeParticleSnapshots) {
                  if(!entry.visible) continue;
                  if((entry.snapshot.layers & camLayers) === 0) continue;
                  const pool = particlePools.get(entity);
                  if(pool && pool.count > 0) passParticleCap += pool.count;
                }
              }

              if(totalSpriteRows > 0 || passParticleCap > 0) {
                spriteScratch.prepareCamera(cam, frustum);
                if(usePackedSprites) {
                  const base = spriteScratch.ensurePass(totalSpriteRows + passParticleCap);
                  const passFloats = spriteScratch.floats.subarray(base * 24);
                  const passMeta = spriteScratch.meta.subarray(base * 2);
                  const passSortKeys = spriteScratch.sortKeys;
                  let passCount = 0;
                  for(let chi = 0; chi < spriteChunks.length; chi++) {
                    const ch = spriteChunks[chi]!;
                    passCount = extractSpritesNative!(
                      ch.count,
                      ch.matrices,
                      ch.visible,
                      ch.textures,
                      ch.colors,
                      ch.widths,
                      ch.heights,
                      ch.anchors,
                      ch.uvRects,
                      ch.flipX,
                      ch.flipY,
                      ch.layers,
                      spriteScratch.planes,
                      camLayers,
                      spriteScratch.camMode,
                      passCount,
                      passFloats,
                      passMeta,
                      passSortKeys
                    );
                  }
                  if(passParticleCap > 0) {
                    for(const [entity, entry] of activeParticleSnapshots) {
                      if(!entry.visible) continue;
                      if((entry.snapshot.layers & camLayers) === 0) continue;
                      const pool = particlePools.get(entity);
                      if(pool && pool.count > 0) {
                        passCount = pool.extractPackedDraws(
                          entry.snapshot,
                          cam,
                          passCount,
                          passFloats,
                          passMeta,
                          passSortKeys
                        );
                      }
                    }
                  }
                  if(passCount > 1) {
                    sortPackedSpritesNative!(
                      passCount,
                      passFloats.subarray(0, passCount * 24),
                      passMeta.subarray(0, passCount * 2),
                      passSortKeys.subarray(0, passCount)
                    );
                  }
                  spriteScratch.commit(passCount);
                  if(passCount > 0) {
                    passPackedSprites = {
                      count: passCount,
                      floats: passFloats.subarray(0, passCount * 24),
                      meta: passMeta.subarray(0, passCount * 2)
                    };
                  }
                } else {
                  if(totalSpriteRows > 0) {
                    const planes = spriteScratch.planes;
                    for(let chi = 0; chi < spriteChunks.length; chi++) {
                      const ch = spriteChunks[chi]!;
                      const drawsForChunk = spriteDrawCache![chi]!;
                      const { count, matrices, visible, widths, heights, anchors, layers } = ch;
                      for(let row = 0; row < count; row++) {
                        if(!visible[row]) continue;
                        const layer = layers ? layers[row]! >>> 0 : DEFAULT_ENTITY_LAYERS;
                        if((layer & camLayers) === 0) continue;
                        const aOff = row * 2;
                        if(!spriteIntersectsFrustum(matrices, row * 16, widths[row]!, heights[row]!, anchors[aOff]!, anchors[aOff + 1]!, planes)) {
                          continue;
                        }
                        let draw = drawsForChunk[row];
                        if(!draw) {
                          draw = extractSpriteDraw(ch, row, layer);
                          drawsForChunk[row] = draw;
                          sprites.push(draw);
                        }
                        passSprites.push(draw);
                      }
                    }
                  }

                  // Append camera-facing billboarded particles for this camera pass
                  if(passParticleCap > 0) {
                    const beforeCount = passSprites.length;
                    for(const [entity, entry] of activeParticleSnapshots) {
                      if(!entry.visible) continue;
                      if((entry.snapshot.layers & camLayers) === 0) continue;
                      const pool = particlePools.get(entity);
                      if(pool && pool.count > 0) {
                        pool.extractDraws(entry.snapshot, cam, passSprites);
                      }
                    }
                    for(let pi = beforeCount; pi < passSprites.length; pi++) {
                      const pDraw = passSprites[pi]!;
                      if(!seenSprites!.has(pDraw)) {
                        seenSprites!.add(pDraw);
                        sprites.push(pDraw);
                      }
                    }
                  }
                }
              }

              if(passSprites.length > 1) {
                if(cam.kind === "3d") {
                  const cpx = cam.position.x, cpy = cam.position.y, cpz = cam.position.z;
                  passSprites.sort((a, b) => {
                    const ad = a.modelMatrix.data;
                    const bd = b.modelMatrix.data;
                    const da = (ad[12]! - cpx) ** 2 + (ad[13]! - cpy) ** 2 + (ad[14]! - cpz) ** 2;
                    const db = (bd[12]! - cpx) ** 2 + (bd[13]! - cpy) ** 2 + (bd[14]! - cpz) ** 2;
                    return db - da;
                  });
                } else {
                  passSprites.sort((a, b) => a.z - b.z);
                }
              }

              const camSampling = cameraSamplingInfo[ci]!;
              const sampling = camSampling.sampling;
              const target = sampling && cam.target ? textures.get(cam.target) : undefined;
              cameraPasses.push({
                taa: camSampling.taa,
                temporal: sampling ? history.capture(
                  cam.entity!, cam, sampling,
                  target?.width ?? platform.presentation.pixelWidth,
                  target?.height ?? platform.presentation.pixelHeight,
                  passOpaque, passTransparent, time.elapsed
                ) : undefined,
                camera: cam,
                opaqueMeshes: passOpaque,
                transparentMeshes: passTransparent,
                sprites: passSprites,
                packedOpaqueMeshes: packedOpaqueByCam[ci],
                packedSprites: passPackedSprites,
                shadowCasters: passShadowCasters
              });
            }

            // Keep top-level union lists sorted consistently for packet consumers
            if(opaqueMeshes.length > 1) {
              opaqueMeshes.sort(compareOpaque);
            }
            if(transparentMeshes.length > 1) {
              const camPos = cameras[0]!.position;
              transparentMeshes.sort((a, b) => {
                const ac = a.worldBoundsCenter ?? a.worldPosition;
                const bc = b.worldBoundsCenter ?? b.worldPosition;
                return bc.distanceSq(camPos) - ac.distanceSq(camPos);
              });
            }
            if(sprites.length > 1) {
              sprites.sort((a, b) => a.z - b.z);
            }
          } else {
            // No active cameras: retain unculled visible draws on top-level packet for headless inspection
            for(let i = 0; i < candidateMeshes.length; i++) {
              const draw = candidateMeshes[i]!;
              if(isTransparent(draw.material.alphaMode)) {
                transparentMeshes.push(draw);
              } else {
                opaqueMeshes.push(draw);
              }
            }
            for(let chi = 0; chi < spriteChunks.length; chi++) {
              const ch = spriteChunks[chi]!;
              for(let row = 0; row < ch.count; row++) {
                if(!ch.visible[row]) continue;
                const layer = ch.layers ? ch.layers[row]! >>> 0 : DEFAULT_ENTITY_LAYERS;
                sprites.push(extractSpriteDraw(ch, row, layer));
              }
            }
            if(activeParticleSnapshots.size > 0) {
              for(const [entity, entry] of activeParticleSnapshots) {
                if(!entry.visible) continue;
                const pool = particlePools.get(entity);
                if(pool && pool.count > 0) {
                  pool.extractDraws(entry.snapshot, null, sprites);
                }
              }
            }
            if(sprites.length > 1) sprites.sort((a, b) => a.z - b.z);
          }

          // 6. Extract lights (Directional, Point, Spot)
          const directionalLights: ExtractedDirectionalLight[] = [];
          for(const { $entity: entity, l, gt } of dirLights) {
            const worldMat = gt.matrix.toMat4();
            const direction = worldMat.transformVector([0, 0, -1]).normalize();
            directionalLights.push({
              direction,
              color: l.color.toColor(),
              illuminance: l.illuminance,
              shadows: l.shadows,
              layers: readRenderLayers(entity, DEFAULT_LIGHT_LAYERS)
            });
          }

          const pointLights: ExtractedPointLight[] = [];
          for(const { $entity: entity, l, gt } of ptLights) {
            const worldMat = gt.matrix.toMat4();
            pointLights.push({
              position: new Vec3(worldMat.data[12]!, worldMat.data[13]!, worldMat.data[14]!),
              color: l.color.toColor(),
              intensity: l.intensity,
              range: l.range,
              shadows: l.shadows,
              layers: readRenderLayers(entity, DEFAULT_LIGHT_LAYERS)
            });
          }

          const extractedSpotLights: ExtractedSpotLight[] = [];
          for(const { $entity: entity, l, gt } of spotLights) {
            const worldMat = gt.matrix.toMat4();
            const direction = worldMat.transformVector([0, 0, -1]).normalize();
            extractedSpotLights.push({
              position: new Vec3(worldMat.data[12]!, worldMat.data[13]!, worldMat.data[14]!),
              direction,
              color: l.color.toColor(),
              intensity: l.intensity,
              range: l.range,
              innerAngle: l.innerAngle,
              outerAngle: l.outerAngle,
              shadows: l.shadows,
              layers: readRenderLayers(entity, DEFAULT_LIGHT_LAYERS)
            });
          }

          const packet: RenderFramePacket = {
            elapsed: time.elapsed,
            cameras,
            cameraPasses,
            opaqueMeshes,
            transparentMeshes,
            sprites,
            packedVisibleMeshes: usePackedMeshes ? packedVisibleMeshes : undefined,
            directionalLights,
            pointLights,
            spotLights: extractedSpotLights,
            ambientColor: ambient.color instanceof Color ? ambient.color : Color.linear(0.15, 0.17, 0.22, 1),
            ambientBrightness: ambient.brightness,
            gizmoVertices: gizmoSource.drainVertices(),
            uiBatches: uiOverlaySource.drainBatches()
          };

          submitted = false;
          try {
            renderGraph.execute(packet, backend, stats, game.frameObserver);
          } finally {
            history.finishFrame(submitted);
          }
        }
      ).named("RenderFeature::render")
    );
  }
}

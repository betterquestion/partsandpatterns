import { Feature, PostUpdate, Render, system, type Game } from "../app/index.ts";
import { AssetFeature, Assets, AssetServer, parseAssetPath } from "../assets/index.ts";
import { mut, query, type Entity, type Handle, type World } from "../ecs/index.ts";
import { Color, Frustum, Mat4, Vec3 } from "../math/index.ts";
import { getNativeHostGlobal, PlatformResource } from "../platform/index.ts";
import { ChildOf, GlobalTransform, TransformFeature, TransformPropagateSet } from "../transform/index.ts";
import {
  AmbientLight,
  Camera2D,
  Camera3D,
  CastShadows,
  DirectionalLight,
  InheritedVisibility,
  Mesh3D,
  MeshMaterial,
  PointLight,
  ReceiveShadows,
  Sprite,
  Visibility,
  type VisibilityMode
} from "./components.ts";
import {
  createDefaultRenderBackend,
  GizmoSourceResource,
  RenderBackendResource,
  RenderGraph,
  RenderGraphResource,
  RenderStats,
  UiOverlaySourceResource,
  type ExtractedCamera,
  type ExtractedDirectionalLight,
  type ExtractedMeshDraw,
  type ExtractedPointLight,
  type ExtractedSpriteDraw,
  type RenderFramePacket
} from "./gpu.ts";
import { Material, StandardMaterial } from "./material.ts";
import { Mesh, Texture } from "./mesh.ts";
import {
  GltfScene,
  loadGltfMeshAsset,
  loadGltfSceneAsset,
  SceneRoot,
  spawnGltfSceneChildren,
  type GltfSceneData
} from "./gltf.ts";

const FALLBACK_MATERIAL = StandardMaterial();

export class RenderFeature extends Feature {
  static override readonly requires = [TransformFeature, AssetFeature];
  build(game: Game): void {
    const assets = game.world.requireResource(AssetServer);
    assets.ensureStore(Mesh);
    assets.ensureStore(Material);
    assets.ensureStore(Texture);
    assets.ensureStore(GltfScene);

    // Register native SDL3_image Texture loader when running inside the native host
    assets.registerLoader(Texture, async (path, fs) => {
      const { filePath } = parseAssetPath(path);
      const bytes = await fs.readAssetBytes(filePath);
      const host = getNativeHostGlobal() as (ReturnType<typeof getNativeHostGlobal> & {
        image?: { decode(data: Uint8Array): { width: number, height: number, pixels: Uint8Array } }
      }) | undefined;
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
    if(!game.world.hasResource(RenderBackendResource)) {
      game.insertResource(RenderBackendResource, createDefaultRenderBackend());
    }
    if(!game.world.hasResource(GizmoSourceResource)) {
      game.insertResource(GizmoSourceResource);
    }
    if(!game.world.hasResource(UiOverlaySourceResource)) {
      game.insertResource(UiOverlaySourceResource);
    }

    const graph = new RenderGraph()
      .addNode({
        name: "SubmitFrame",
        run(packet, backend, stats) {
          backend.renderFrame(packet, stats);
        }
      });
    game.insertResource(RenderGraphResource, graph);

    type EcsArchetype = ReturnType<World["_archetypes"]> extends IterableIterator<infer A> ? A : never;
    const visScratchLoc: { arch: EcsArchetype | undefined, row: number } = { arch: undefined, row: -1 };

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

          for(const [entity, { sr }] of sceneRoots) {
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

    // Visibility propagation in PostUpdate
    game.addSystem(
      PostUpdate,
      system(
        { vis: query({ v: Visibility, iv: mut(InheritedVisibility) }) },
        ({ vis }) => {
          for(const [entity, { v, iv }] of vis) {
            const mode = v.mode;
            if(mode === "hidden") {
              if(iv.visible) iv.visible = false;
              continue;
            }
            if(mode === "visible") {
              if(!iv.visible) iv.visible = true;
              continue;
            }
            // Inherited: walk up ChildOf chain using zero-alloc archetype lookup
            let visible = true;
            let curr = entity;
            while(true) {
              const parents = game.world.targets(curr, ChildOf);
              if(parents.length === 0) break;
              const parent = parents[0]!;
              if(game.world._locateEntity(parent, visScratchLoc) && visScratchLoc.arch) {
                const pVisCols = visScratchLoc.arch.columns.get(Visibility.id);
                if(pVisCols && (pVisCols.mode as VisibilityMode[])[visScratchLoc.row]! === "hidden") {
                  visible = false;
                  break;
                }
              }
              curr = parent;
            }
            if(iv.visible !== visible) iv.visible = visible;
          }
        }
      ).named("RenderFeature::visibility")
    );

    const scratchFrustum = new Frustum();
    interface MutableMeshDraw {
      meshHandle: ExtractedMeshDraw["meshHandle"],
      material: ExtractedMeshDraw["material"],
      modelMatrix: Mat4,
      worldPosition: Vec3,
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
        material: FALLBACK_MATERIAL,
        modelMatrix: new Mat4(),
        worldPosition: new Vec3(),
        castShadows: false,
        receiveShadows: false
      };
      drawPool.push(entry);
      drawPoolUsed++;
      return entry;
    }

    // Extract -> Prepare -> RenderGraph -> Present in Render schedule
    game.addSystem(
      Render,
      system(
        {
          platform: PlatformResource,
          meshes: Assets(Mesh),
          materials: Assets(Material),
          textures: Assets(Texture),
          ambient: AmbientLight,
          backend: RenderBackendResource,
          renderGraph: RenderGraphResource,
          stats: mut(RenderStats),
          gizmoSource: GizmoSourceResource,
          uiOverlaySource: UiOverlaySourceResource,
          cameras3d: query({ cam: Camera3D, gt: GlobalTransform }),
          cameras2d: query({ cam: Camera2D, gt: GlobalTransform }),
          meshEntities: query({ m: Mesh3D, mat: MeshMaterial, gt: GlobalTransform, vis: InheritedVisibility }),
          spriteEntities: query({ s: Sprite, gt: GlobalTransform, vis: InheritedVisibility }),
          dirLights: query({ l: DirectionalLight, gt: GlobalTransform }),
          ptLights: query({ l: PointLight, gt: GlobalTransform })
        },
        ({
          platform,
          meshes,
          materials,
          textures,
          ambient,
          backend,
          renderGraph,
          stats,
          gizmoSource,
          uiOverlaySource,
          cameras3d,
          cameras2d,
          meshEntities,
          spriteEntities,
          dirLights,
          ptLights
        }) => {
          // 1. Prepare: upload dirty meshes & textures to GPU backend
          const dirtyMeshes = meshes.dirtyHandles();
          for(let i = 0; i < dirtyMeshes.length; i++) {
            const h = dirtyMeshes[i]!;
            const data = meshes.get(h);
            if(data) backend.uploadMesh(h, data);
          }
          meshes.clearDirty();

          const dirtyTextures = textures.dirtyHandles();
          for(let i = 0; i < dirtyTextures.length; i++) {
            const h = dirtyTextures[i]!;
            const data = textures.get(h);
            if(data) backend.uploadTexture(h, data);
          }
          textures.clearDirty();
          materials.clearDirty();

          // 2. Extract cameras
          const aspect =
            platform.windowing.height > 0
              ? platform.windowing.width / platform.windowing.height
              : 16 / 9;

          const cameras: ExtractedCamera[] = [];
          for(const [, { cam, gt }] of cameras3d) {
            if(!cam.active) continue;
            const worldMat = gt.matrix.toMat4();
            const viewMat = worldMat.invert() ?? Mat4.identity();
            const projMat =
              cam.projectionType === "orthographic"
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
            cameras.push({
              kind: "3d",
              order: cam.order,
              viewMatrix: viewMat,
              projectionMatrix: projMat,
              viewProjectionMatrix: vp,
              position: pos,
              clearColor: cam.clearColor.toColor()
            });
          }

          for(const [, { cam, gt }] of cameras2d) {
            if(!cam.active) continue;
            const worldMat = gt.matrix.toMat4();
            const viewMat = worldMat.invert() ?? Mat4.identity();
            const halfW = (platform.windowing.width * 0.5) / Math.max(0.001, cam.zoom);
            const halfH = (platform.windowing.height * 0.5) / Math.max(0.001, cam.zoom);
            const projMat = Mat4.orthographic(-halfW, halfW, -halfH, halfH, cam.near, cam.far);
            const vp = projMat.multiply(viewMat);
            const pos = new Vec3(worldMat.data[12]!, worldMat.data[13]!, worldMat.data[14]!);
            cameras.push({
              kind: "2d",
              order: cam.order,
              viewMatrix: viewMat,
              projectionMatrix: projMat,
              viewProjectionMatrix: vp,
              position: pos,
              clearColor: cam.clearColor.toColor()
            });
          }

          cameras.sort((a, b) => a.order - b.order);

          const primaryFrustum = cameras[0]
            ? Frustum.fromViewProjectionInto(cameras[0].viewProjectionMatrix, scratchFrustum)
            : null;

          // 3. Extract visible meshes (with zero-alloc bounding-sphere frustum culling)
          drawPoolUsed = 0;
          const opaqueMeshes: ExtractedMeshDraw[] = [];
          const transparentMeshes: ExtractedMeshDraw[] = [];

          for(const [entity, { m, mat, gt, vis }] of meshEntities) {
            if(!vis.visible) continue;
            const meshHandle = m.mesh;
            const meshData = meshes.get(meshHandle);
            if(!meshData) continue;

            const rawBuf = gt.matrix.rawBuffer;
            const off = gt.matrix.rawOffset;
            const wx = rawBuf[off + 12]!;
            const wy = rawBuf[off + 13]!;
            const wz = rawBuf[off + 14]!;

            if(primaryFrustum) {
              let localRadius = meshData.boundsRadius;
              if(localRadius === undefined) {
                const hx = (meshData.bounds.max.x - meshData.bounds.min.x) * 0.5;
                const hy = (meshData.bounds.max.y - meshData.bounds.min.y) * 0.5;
                const hz = (meshData.bounds.max.z - meshData.bounds.min.z) * 0.5;
                localRadius = Math.sqrt(hx * hx + hy * hy + hz * hz);
              }
              const m0 = rawBuf[off]!, m1 = rawBuf[off + 1]!, m2 = rawBuf[off + 2]!;
              const m4 = rawBuf[off + 4]!, m5 = rawBuf[off + 5]!, m6 = rawBuf[off + 6]!;
              const m8 = rawBuf[off + 8]!, m9 = rawBuf[off + 9]!, m10 = rawBuf[off + 10]!;
              const sx2 = m0 * m0 + m1 * m1 + m2 * m2;
              const sy2 = m4 * m4 + m5 * m5 + m6 * m6;
              const sz2 = m8 * m8 + m9 * m9 + m10 * m10;
              const maxScaleSq = sx2 > sy2 ? (sx2 > sz2 ? sx2 : sz2) : (sy2 > sz2 ? sy2 : sz2);
              const radius = localRadius * Math.sqrt(maxScaleSq);
              if(!primaryFrustum.intersectsSphereXYZ(wx, wy, wz, radius)) {
                continue;
              }
            }

            const material = materials.get(mat.material) ?? FALLBACK_MATERIAL;
            const draw = allocMeshDraw();
            draw.meshHandle = meshHandle;
            draw.material = material;
            const dst = draw.modelMatrix.data;
            for(let k = 0; k < 16; k++) dst[k] = rawBuf[off + k]!;
            draw.worldPosition.set(wx, wy, wz);
            draw.castShadows = game.world.has(entity, CastShadows);
            draw.receiveShadows = game.world.has(entity, ReceiveShadows);

            if(material.alphaMode === "blend") {
              transparentMeshes.push(draw);
            } else {
              opaqueMeshes.push(draw);
            }
          }

          // Group opaque draws by mesh & texture to minimize GPU buffer/texture rebinds
          if(opaqueMeshes.length > 1) {
            opaqueMeshes.sort((a, b) => {
              const md = a.meshHandle - b.meshHandle;
              if(md !== 0) return md;
              return (a.material.baseColorTexture ?? 0) - (b.material.baseColorTexture ?? 0);
            });
          }

          // Back-to-front sort for transparent meshes relative to primary camera
          if(transparentMeshes.length > 1 && cameras[0]) {
            const camPos = cameras[0].position;
            transparentMeshes.sort(
              (a, b) => b.worldPosition.distanceSq(camPos) - a.worldPosition.distanceSq(camPos)
            );
          }

          // 4. Extract 2D sprites sorted by Z
          const sprites: ExtractedSpriteDraw[] = [];
          for(const [, { s, gt, vis }] of spriteEntities) {
            if(!vis.visible) continue;
            const modelMatrix = gt.matrix.toMat4();
            sprites.push({
              textureHandle: s.texture,
              modelMatrix,
              z: modelMatrix.data[14]!,
              color: s.color.toColor(),
              width: s.width,
              height: s.height
            });
          }
          sprites.sort((a, b) => a.z - b.z);

          // 5. Extract lights
          const directionalLights: ExtractedDirectionalLight[] = [];
          for(const [, { l, gt }] of dirLights) {
            const worldMat = gt.matrix.toMat4();
            const direction = worldMat.transformVector([0, 0, -1]).normalize();
            directionalLights.push({
              direction,
              color: l.color.toColor(),
              illuminance: l.illuminance,
              shadows: l.shadows
            });
          }

          const pointLights: ExtractedPointLight[] = [];
          for(const [, { l, gt }] of ptLights) {
            const worldMat = gt.matrix.toMat4();
            pointLights.push({
              position: new Vec3(worldMat.data[12]!, worldMat.data[13]!, worldMat.data[14]!),
              color: l.color.toColor(),
              intensity: l.intensity,
              range: l.range
            });
          }

          const packet: RenderFramePacket = {
            cameras,
            opaqueMeshes,
            transparentMeshes,
            sprites,
            directionalLights,
            pointLights,
            ambientColor: ambient.color instanceof Color ? ambient.color : Color.linear(0.15, 0.17, 0.22, 1),
            ambientBrightness: ambient.brightness,
            gizmoVertices: gizmoSource.drainVertices(),
            uiBatches: uiOverlaySource.drainBatches()
          };

          renderGraph.execute(packet, backend, stats);
        }
      ).named("RenderFeature::render")
    );
  }
}

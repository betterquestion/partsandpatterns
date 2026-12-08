import { Plugin, PostUpdate, Render, system, type Game } from "../app/index.ts";
import { AssetPlugin, Assets, AssetServer, parseAssetPath } from "../assets/index.ts";
import { mut, query } from "../ecs/index.ts";
import { Color, Frustum, Mat4, Vec3, BoundingSphere } from "../math/index.ts";
import { getNativeHostGlobal, PlatformResource } from "../platform/index.ts";
import { ChildOf, GlobalTransform, TransformPlugin } from "../transform/index.ts";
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
  Visibility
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
import { createMeshData, Mesh, Texture } from "./mesh.ts";

const FALLBACK_MATERIAL = StandardMaterial();

export class RenderPlugin extends Plugin {
  static override readonly requires = [TransformPlugin, AssetPlugin];
  build(game: Game): void {
    const assets = game.world.requireResource(AssetServer);
    assets.ensureStore(Mesh);
    assets.ensureStore(Material);
    assets.ensureStore(Texture);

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

    // Register native cgltf Mesh loader supporting sub-asset paths like "models/cube.glb#Mesh0"
    assets.registerLoader(Mesh, async (path, fs) => {
      const { filePath, subAsset } = parseAssetPath(path);
      let meshIndex = 0;
      if(subAsset) {
        const m = /^Mesh(\d+)$/i.exec(subAsset);
        if(m) meshIndex = Number(m[1]);
      }
      const bytes = await fs.readAssetBytes(filePath);
      const host = getNativeHostGlobal() as (ReturnType<typeof getNativeHostGlobal> & {
        gltf?: {
          parseMesh(data: Uint8Array, index?: number): {
            positions: Float32Array,
            normals: Float32Array,
            uvs: Float32Array,
            indices: Uint32Array
          }
        }
      }) | undefined;
      if(!host?.gltf) {
        throw new Error(`glTF/GLB mesh loading for "${path}" requires the native cgltf host`);
      }
      const parsed = host.gltf.parseMesh(bytes, meshIndex);
      return createMeshData(parsed.positions, parsed.normals, parsed.uvs, parsed.indices);
    });

    if(!game.world.hasResource(AmbientLight)) {
      game.insertResource(AmbientLight, AmbientLight.defaultFactory!());
    }
    if(!game.world.hasResource(RenderStats)) {
      game.insertResource(RenderStats, RenderStats.defaultFactory!());
    }
    if(!game.world.hasResource(RenderBackendResource)) {
      game.insertResource(RenderBackendResource, createDefaultRenderBackend());
    }
    if(!game.world.hasResource(GizmoSourceResource)) {
      game.insertResource(GizmoSourceResource, GizmoSourceResource.defaultFactory!());
    }
    if(!game.world.hasResource(UiOverlaySourceResource)) {
      game.insertResource(UiOverlaySourceResource, UiOverlaySourceResource.defaultFactory!());
    }

    const graph = new RenderGraph()
      .addNode({
        name: "SubmitFrame",
        run(packet, backend, stats) {
          backend.renderFrame(packet, stats);
        }
      });
    game.insertResource(RenderGraphResource, graph);

    // Visibility propagation in PostUpdate
    game.addSystem(
      PostUpdate,
      system(
        { vis: query({ v: Visibility, iv: mut(InheritedVisibility) }) },
        ({ vis }) => {
          for(const [entity, { v, iv }] of vis) {
            if(v.mode === "hidden") {
              iv.visible = false;
              continue;
            }
            if(v.mode === "visible") {
              iv.visible = true;
              continue;
            }
            // Inherited: walk up ChildOf chain
            let visible = true;
            let curr = entity;
            while(true) {
              const parents = game.world.targets(curr, ChildOf);
              if(parents.length === 0) break;
              const parent = parents[0]!;
              const pVis = game.world.get(parent, Visibility);
              if(pVis && pVis.mode === "hidden") {
                visible = false;
                break;
              }
              curr = parent;
            }
            iv.visible = visible;
          }
        }
      ).named("RenderPlugin::visibility")
    );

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

          const primaryFrustum = cameras[0] ? Frustum.fromViewProjection(cameras[0].viewProjectionMatrix) : null;

          // 3. Extract visible meshes (with bounding-sphere frustum culling)
          const opaqueMeshes: ExtractedMeshDraw[] = [];
          const transparentMeshes: ExtractedMeshDraw[] = [];

          for(const [entity, { m, mat, gt, vis }] of meshEntities) {
            if(!vis.visible) continue;
            const meshData = meshes.get(m.mesh);
            if(!meshData) continue;

            const modelMatrix = gt.matrix.toMat4();
            const worldPos = new Vec3(modelMatrix.data[12]!, modelMatrix.data[13]!, modelMatrix.data[14]!);

            if(primaryFrustum) {
              const halfExtent = meshData.bounds.max.sub(meshData.bounds.min).scale(0.5);
              const sx = Math.hypot(modelMatrix.data[0]!, modelMatrix.data[1]!, modelMatrix.data[2]!);
              const sy = Math.hypot(modelMatrix.data[4]!, modelMatrix.data[5]!, modelMatrix.data[6]!);
              const sz = Math.hypot(modelMatrix.data[8]!, modelMatrix.data[9]!, modelMatrix.data[10]!);
              const radius = halfExtent.length() * Math.max(sx, sy, sz);
              if(!primaryFrustum.intersectsSphere(new BoundingSphere(worldPos, radius))) {
                continue;
              }
            }

            const material = materials.get(mat.material) ?? FALLBACK_MATERIAL;
            const draw: ExtractedMeshDraw = {
              meshHandle: m.mesh,
              material,
              modelMatrix,
              worldPosition: worldPos,
              castShadows: game.world.has(entity, CastShadows),
              receiveShadows: game.world.has(entity, ReceiveShadows)
            };

            if(material.alphaMode === "blend") {
              transparentMeshes.push(draw);
            } else {
              opaqueMeshes.push(draw);
            }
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
      ).named("RenderPlugin::render")
    );
  }
}

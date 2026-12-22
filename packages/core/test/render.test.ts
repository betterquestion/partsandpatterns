import { describe, expect, it } from "bun:test";
import { createGame } from "../src/app/index.ts";
import { AssetFeature, Assets, AssetServer } from "../src/assets/index.ts";
import { query, type Handle } from "../src/ecs/index.ts";
import { Color, Mat4, Quat, Vec2, Vec3, Vec4 } from "../src/math/index.ts";
import {
  Bloom,
  buildSpriteModelMatrix,
  Camera2D,
  Camera3D,
  camera3D,
  CastShadows,
  ColorGrading,
  computeDirectionalShadowMatrix,
  createCheckerboardTexture,
  createCubeMesh,
  createMeshData,
  createPlaneMesh,
  createQuadMesh,
  createSphereMesh,
  DirectionalLight,
  GPU_DRAW_FLAG_ADDITIVE,
  GPU_DRAW_FLAG_ALPHA_BLEND,
  GPU_DRAW_FLAG_DOUBLE_SIDED,
  GPU_DRAW_FLAG_SHADOW_ONLY,
  GPU_LIGHTS_FLOAT_COUNT,
  HeadlessRenderBackend,
  InheritedVisibility,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  NativeGpuRenderBackend,
  packMeshVertices,
  ParticleEmitter,
  PointLight,
  ReceiveShadows,
  RenderBackendResource,
  RenderFeature,
  RenderGraphResource,
  RenderLayers,
  RenderStats,
  SpotLight,
  Sprite,
  StandardMaterial,
  Texture,
  type TextureData,
  Tonemapping,
  Visibility,
  type NativeHostGpuBinding
} from "../src/render/index.ts";
import { ChildOf, GlobalTransform, Transform, TransformFeature } from "../src/transform/index.ts";
import { spriteIntersectsFrustum, SpriteScratch } from "../src/render/culling.ts";
import type { NativeHostGlobal } from "../src/platform/index.ts";

function createOffsetCubeMesh(offsetX: number, offsetY: number, offsetZ: number, size = 1) {
  const base = createCubeMesh(size);
  const pos = new Float32Array(base.positions.length);
  for(let i = 0; i < base.positions.length; i += 3) {
    pos[i] = base.positions[i]! + offsetX;
    pos[i + 1] = base.positions[i + 1]! + offsetY;
    pos[i + 2] = base.positions[i + 2]! + offsetZ;
  }
  return createMeshData(pos, base.normals, base.uvs, base.indices);
}

describe("partsandpatterns/render", () => {
  it("generates procedural meshes and packs interleaved vertex buffers", () => {
    const cube = createCubeMesh(2);
    expect(cube.vertexCount).toBe(24);
    expect(cube.indexCount).toBe(36);
    expect(cube.bounds.min.equals([-1, -1, -1])).toBe(true);
    expect(cube.bounds.max.equals([1, 1, 1])).toBe(true);
    expect(cube.boundsCenter?.equals([0, 0, 0])).toBe(true);

    const packed = packMeshVertices(cube);
    expect(packed.length).toBe(24 * 8);

    const plane = createPlaneMesh(4, 4);
    expect(plane.indexCount).toBe(6);

    const quad = createQuadMesh(2, 3);
    expect(quad.indexCount).toBe(6);

    const tex = createCheckerboardTexture(16, 4);
    expect(tex.width).toBe(16);
    expect(tex.pixels.length).toBe(16 * 16 * 4);

    const sphere = createSphereMesh(1, 12, 8);
    expect(sphere.vertexCount).toBe(13 * 9);
    function position(i: number) {
      const offset = sphere.indices[i]! * 3;
      return new Vec3(sphere.positions[offset]!, sphere.positions[offset + 1]!, sphere.positions[offset + 2]!);
    }
    for(let i = 0; i < sphere.indexCount; i += 3) {
      const a = position(i);
      const outward = position(i + 1).sub(a).cross(position(i + 2).sub(a));
      // Degenerate triangles at the poles have zero area.
      expect(outward.dot(a)).toBeGreaterThanOrEqual(-1e-8);
    }
  });

  it("extracts cameras, culls out-of-frustum meshes, propagates visibility, sorts transparents & sprites, and executes RenderGraph", () => {
    const backend = new HeadlessRenderBackend();
    const customPassLog: string[] = [];

    const game = createGame({ mode: "test" })
      .insertResource(RenderBackendResource, backend)
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .start();

    game.world.requireResource(RenderGraphResource).insertBefore("SubmitFrame", {
      name: "CustomPreSubmit",
      run() { customPassLog.push("ran"); }
    });

    const assets = game.world.requireResource(AssetServer);
    const cubeHandle = assets.add(Mesh, createCubeMesh(1));
    const checkerHandle = assets.add(Texture, createCheckerboardTexture(16, 4));
    const opaqueMat = assets.add(Material, StandardMaterial({
      baseColor: Color.hex(0x3b82f6),
      baseColorTexture: checkerHandle,
      roughness: 0.4
    }));
    const glassMat = assets.add(Material, StandardMaterial({ baseColor: Color.srgb(1, 1, 1, 0.5), alphaMode: "blend" }));

    // Camera at (0, 2, 6) looking at origin
    game.world.spawn(
      ...camera3D({
        transform: Transform.fromXYZ(0, 2, 6).lookingAt(0, 0, 0),
        projection: { type: "perspective", fovY: Math.PI / 3 },
        bloom: { intensity: 0.25 },
        tonemapping: "aces"
      })
    );

    game.world.spawn(
      DirectionalLight({ color: Color.srgb(1, 0.96, 0.9), illuminance: 10000, shadows: true }),
      Transform.lookingAt(-0.4, -1, -0.5)
    );
    game.world.spawn(PointLight({ intensity: 500, range: 10 }), Transform.fromXYZ(2, 3, 2));

    // Visible opaque cube at origin
    game.world.spawn(Mesh3D({ mesh: cubeHandle }), MeshMaterial({ material: opaqueMat }), Transform.fromXYZ(0, 0, 0));

    // Two transparent cubes at different distances (should sort back-to-front)
    game.world.spawn(Mesh3D({ mesh: cubeHandle }), MeshMaterial({ material: glassMat }), Transform.fromXYZ(0, 0, 1));
    game.world.spawn(Mesh3D({ mesh: cubeHandle }), MeshMaterial({ material: glassMat }), Transform.fromXYZ(0, 0, -2));

    // Behind-camera cube (should be frustum culled!)
    game.world.spawn(Mesh3D({ mesh: cubeHandle }), MeshMaterial({ material: opaqueMat }), Transform.fromXYZ(0, 0, 50));

    // Hidden parent -> child should inherit hidden visibility
    const hiddenParent = game.world.spawn(Transform.fromXYZ(0, 0, 0), Visibility({ mode: "hidden" }));
    game.world.spawn(ChildOf(hiddenParent), Mesh3D({ mesh: cubeHandle }), MeshMaterial({ material: opaqueMat }));

    // 2D sprites sorted by Z
    game.world.spawn(Sprite({ width: 2, height: 2 }), Transform.fromXYZ(0, 0, 5));
    game.world.spawn(Sprite({ width: 2, height: 2 }), Transform.fromXYZ(0, 0, 1));

    game.frame(1 / 60);

    expect(customPassLog).toEqual(["ran"]);
    expect(backend.uploadedMeshes.has(cubeHandle)).toBe(true);
    expect(backend.uploadedTextures.has(checkerHandle)).toBe(true);
    expect(backend.lastPacket).not.toBeNull();
    expect(backend.lastPacket!.opaqueMeshes.length).toBe(1);
    expect(backend.lastPacket!.transparentMeshes.length).toBe(2);
    // Back-to-front: z=-2 is farther from cam(z=6) than z=1
    expect(backend.lastPacket!.transparentMeshes[0]!.worldPosition.z).toBeCloseTo(-2);
    expect(backend.lastPacket!.transparentMeshes[1]!.worldPosition.z).toBeCloseTo(1);
    // Sprites sorted ascending Z
    expect(backend.lastPacket!.sprites.map(s => s.z)).toEqual([1, 5]);
    expect(backend.lastPacket!.directionalLights.length).toBe(1);
    expect(backend.lastPacket!.pointLights.length).toBe(1);

    const stats = game.world.requireResource(RenderStats);
    expect(stats.visibleMeshes).toBe(3);
    expect(stats.visibleSprites).toBe(2);
    expect(stats.drawCalls).toBe(5);

    // Mutating a material updates in-place behind the same handle
    const matStore = game.world.requireResource(Assets(Material));
    matStore.getMut(opaqueMat)!.roughness = 0.9;
    expect(matStore.get(opaqueMat)?.roughness).toBe(0.9);
  });

  it("transforms local AABB center into world space for offset-bounds frustum culling (#9)", () => {
    const backend = new HeadlessRenderBackend();
    const game = createGame({ mode: "test" })
      .insertResource(RenderBackendResource, backend)
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .start();

    const assets = game.world.requireResource(AssetServer);
    const mat = assets.add(Material, StandardMaterial());
    // Mesh whose geometry sits at local (0, 0, -25) while local origin is (0, 0, 0)
    const offsetForwardMesh = assets.add(Mesh, createOffsetCubeMesh(0, 0, -25, 2));
    // Mesh whose geometry sits at local (0, 0, +25)
    const offsetBehindMesh = assets.add(Mesh, createOffsetCubeMesh(0, 0, 25, 2));

    // Camera at (0, 0, 5) looking down -Z toward (0, 0, 0)
    game.world.spawn(
      ...camera3D({
        transform: Transform.fromXYZ(0, 0, 5).lookingAt(0, 0, 0),
        projection: { type: "perspective", fovY: Math.PI / 3, near: 0.1, far: 100 }
      })
    );

    // Entity origin is at z = +20 (behind the camera!), but local offset -25 puts actual mesh at z = -5 (in front of camera!)
    game.world.spawn(
      Mesh3D({ mesh: offsetForwardMesh }),
      MeshMaterial({ material: mat }),
      Transform.fromXYZ(0, 0, 20)
    );

    // Entity origin is at z = 0 (in front of camera!), but local offset +25 puts actual mesh at z = +25 (behind camera!)
    game.world.spawn(
      Mesh3D({ mesh: offsetBehindMesh }),
      MeshMaterial({ material: mat }),
      Transform.fromXYZ(0, 0, 0)
    );

    game.frame(1 / 60);

    const opaque = backend.lastPacket!.opaqueMeshes;
    expect(opaque.length).toBe(1);
    expect(opaque[0]!.meshHandle).toBe(offsetForwardMesh);
    expect(opaque[0]!.worldBoundsCenter!.z).toBeCloseTo(-5, 3);
  });

  it("handles Visibility cycles without hanging and respects explicit visible ancestors (#9)", () => {
    const backend = new HeadlessRenderBackend();
    const game = createGame({ mode: "test" })
      .insertResource(RenderBackendResource, backend)
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .start();

    // hidden grandparent -> explicit visible parent -> inherited child => MUST be visible!
    const hiddenGrandparent = game.world.spawn(Visibility({ mode: "hidden" }));
    const visibleParent = game.world.spawn(ChildOf(hiddenGrandparent), Visibility({ mode: "visible" }));
    const inheritedUnderVisible = game.world.spawn(ChildOf(visibleParent), Visibility({ mode: "inherited" }));

    // visible grandparent -> explicit hidden parent -> inherited child => MUST be hidden!
    const visibleGrandparent = game.world.spawn(Visibility({ mode: "visible" }));
    const hiddenParent = game.world.spawn(ChildOf(visibleGrandparent), Visibility({ mode: "hidden" }));
    const inheritedUnderHidden = game.world.spawn(ChildOf(hiddenParent), Visibility({ mode: "inherited" }));

    // Cyclic ChildOf graph injected into relation map (defensive guard against corrupted/deserialized cycles):
    // A -> B -> A, and self-cycle C -> C
    const cycleA = game.world.spawn(Visibility({ mode: "inherited" }));
    const cycleB = game.world.spawn(ChildOf(cycleA), Visibility({ mode: "inherited" }));
    const selfCycle = game.world.spawn(Visibility({ mode: "inherited" }));
    const outRel = (game.world as unknown as { outgoingRelations: Map<number, Map<number, Set<number>>> })
      .outgoingRelations.get(ChildOf.id)!;
    outRel.set(cycleA, new Set([cycleB]));
    outRel.set(selfCycle, new Set([selfCycle]));

    // Must complete cleanly without infinite loop
    game.frame(1 / 60);

    const visByEntity = new Map<number, boolean>();
    for(const { $entity: e, iv } of game.world.query(query({ iv: InheritedVisibility }))) {
      visByEntity.set(e, iv.visible);
    }

    expect(visByEntity.get(inheritedUnderVisible)).toBe(true);
    expect(visByEntity.get(inheritedUnderHidden)).toBe(false);
    expect(visByEntity.get(cycleA)).toBe(true);
    expect(visByEntity.get(cycleB)).toBe(true);
    expect(visByEntity.get(selfCycle)).toBe(true);
  });

  it("extracts and renders all cameras with independent culling, RenderLayers, and multi-camera passes (#9)", () => {
    const calls: Array<{
      kind: string,
      clearColorTarget?: boolean,
      meshId?: number,
      drawFlags?: number,
      postFx?: number[],
      fsr1?: boolean,
      renderScale?: number,
      fxaa?: boolean,
      lights?: Float32Array
    }> = [];

    const mockGpu: NativeHostGpuBinding = {
      isAvailable: () => true,
      uploadMesh: () => true,
      uploadTexture: () => true,
      beginFrame(_r, _g, _b, _a, _vp, _lvp, _cam, lights) {
        calls.push({ kind: "beginFrame", clearColorTarget: true, lights: new Float32Array(lights) });
        return true;
      },
      beginCamera(clearColorTarget, _r, _g, _b, _a, _vp, _lvp, _cam, lights) {
        calls.push({ kind: "beginCamera", clearColorTarget, lights: new Float32Array(lights) });
        return true;
      },
      setPostFx(bi, bt, exp, sat, tm, fxaa = false, renderScale = 1, fsr1 = false) {
        calls.push({ kind: "setPostFx", fsr1, renderScale, fxaa, postFx: [bi, bt, exp, sat, tm] });
      },
      drawMesh(meshId, _model, _mat, _tex, _cast, drawFlags) {
        calls.push({ kind: "drawMesh", meshId, drawFlags });
      },
      drawGizmoLines() {},
      endFrame() {
        calls.push({ kind: "endFrame" });
      }
    };

    const nativeBackend = new NativeGpuRenderBackend(mockGpu);
    const game = createGame({ mode: "test" })
      .insertResource(RenderBackendResource, nativeBackend)
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .start();

    const assets = game.world.requireResource(AssetServer);
    const meshLayer0 = assets.add(Mesh, createCubeMesh(1));
    const meshLayer1 = assets.add(Mesh, createCubeMesh(1));
    const matOpaqueDouble = assets.add(Material, StandardMaterial({ doubleSided: true }));
    const matBlendSingle = assets.add(Material, StandardMaterial({ alphaMode: "blend", baseColor: Color.srgb(1, 0, 0, 0.5) }));

    // Camera 0: looks down -Z, layer 0 (mask 1), with Bloom + ColorGrading + Tonemapping("reinhard")
    game.world.spawn(
      ...camera3D({
        order: 0,
        transform: Transform.fromXYZ(0, 0, 6).lookingAt(0, 0, 0),
        bloom: { intensity: 0.5, threshold: 1.2 },
        colorGrading: { exposure: 1.5, saturation: 0.5 },
        upscaling: "fsr1",
        renderScale: 0.75,
        fxaa: true,
        tonemapping: "reinhard"
      }),
      RenderLayers({ mask: 1 })
    );

    // Camera 1: looks down +Z (opposite direction!), layer 1 (mask 2)
    game.world.spawn(
      Camera3D({ order: 1 }),
      Transform.fromXYZ(0, 0, 6).lookingAt(0, 0, 20),
      RenderLayers({ mask: 2 }),
      Tonemapping({ mode: "agx" })
    );

    // Camera 2: 2D overlay camera on layer 2 (mask 4)
    game.world.spawn(
      Camera2D({ order: 2, zoom: 1 }),
      Transform.fromXYZ(0, 0, 0),
      RenderLayers({ mask: 4 })
    );

    // Mesh in front of Camera 0 on layer 0 (double-sided opaque)
    game.world.spawn(
      Mesh3D({ mesh: meshLayer0 }),
      MeshMaterial({ material: matOpaqueDouble }),
      Transform.fromXYZ(0, 0, 0),
      RenderLayers({ mask: 1 })
    );

    // Mesh BEHIND Camera 0 (in front of Camera 1!) on layer 1 (alpha blend)
    game.world.spawn(
      Mesh3D({ mesh: meshLayer1 }),
      MeshMaterial({ material: matBlendSingle }),
      Transform.fromXYZ(0, 0, 14),
      RenderLayers({ mask: 2 })
    );

    // Mesh in front of Camera 0, but ONLY on layer 1 -> MUST NOT appear in Camera 0!
    game.world.spawn(
      Mesh3D({ mesh: meshLayer1 }),
      MeshMaterial({ material: matOpaqueDouble }),
      Transform.fromXYZ(0, 0, -1),
      RenderLayers({ mask: 2 })
    );

    // Sprite on layer 2 -> ONLY appears in Camera 2!
    game.world.spawn(
      Sprite({ width: 32, height: 16, anchor: [0, 0], uvRect: [0.5, 0, 1, 0.5], flipX: true, flipY: false }),
      Transform.fromXYZ(0, 0, 0),
      RenderLayers({ mask: 4 })
    );

    game.frame(1 / 60);

    // Expect 1 beginFrame + 2 beginCamera(false, ...) + 1 endFrame
    expect(calls.filter(c => c.kind === "beginFrame").length).toBe(1);
    const secondaryCams = calls.filter(c => c.kind === "beginCamera");
    expect(secondaryCams.length).toBe(2);
    expect(secondaryCams[0]!.clearColorTarget).toBe(false);
    expect(secondaryCams[1]!.clearColorTarget).toBe(false);
    expect(calls.filter(c => c.kind === "endFrame").length).toBe(1);

    // Post-FX forwarded per camera
    const postFxCalls = calls.filter(c => c.kind === "setPostFx");
    expect(postFxCalls.length).toBe(3);
    expect(postFxCalls[0]!.postFx![0]).toBeCloseTo(0.5);
    expect(postFxCalls[0]!.postFx![1]).toBeCloseTo(1.2);
    expect(postFxCalls[0]!.postFx![2]).toBeCloseTo(1.5);
    expect(postFxCalls[0]!.postFx![3]).toBeCloseTo(0.5);
    expect(postFxCalls[0]!.postFx![4]).toBe(1); // reinhard
    expect(postFxCalls[1]!.postFx).toEqual([0, 1, 1, 1, 3]); // AgX
    expect(postFxCalls.map(c => c.fsr1)).toEqual([true, false, false]);
    expect(postFxCalls.map(c => c.renderScale)).toEqual([0.75, 1, 1]);
    expect(postFxCalls.map(c => c.fxaa)).toEqual([true, false, false]);
    expect(postFxCalls[2]!.postFx).toEqual([0, 1, 1, 1, 0]); // 2d defaults to none

    // Check draws: Camera 0 drew meshLayer0 (doubleSided), Camera 1 drew meshLayer1 (blend), Camera 2 drew sprite quad (doubleSided|blend)
    const meshDraws = calls.filter(c => c.kind === "drawMesh");
    expect(meshDraws.length).toBe(3);
    expect(meshDraws[0]!.meshId).toBe(meshLayer0);
    expect(meshDraws[0]!.drawFlags).toBe(GPU_DRAW_FLAG_DOUBLE_SIDED);
    expect(meshDraws[1]!.meshId).toBe(meshLayer1);
    expect(meshDraws[1]!.drawFlags).toBe(GPU_DRAW_FLAG_ALPHA_BLEND);
    expect(meshDraws[2]!.drawFlags).toBe(GPU_DRAW_FLAG_DOUBLE_SIDED | GPU_DRAW_FLAG_ALPHA_BLEND);

    assets.ensureStore(Material).getMut(matBlendSingle)!.alphaMode = "additive";
    calls.length = 0;
    game.frame(1 / 60);
    const additive = calls.find(c => c.kind === "drawMesh" && c.meshId === meshLayer1);
    expect(additive?.drawFlags).toBe(GPU_DRAW_FLAG_ALPHA_BLEND | GPU_DRAW_FLAG_ADDITIVE);
  });

  it("fits directional shadow frustum relative to the active camera anywhere in world space (#9)", () => {
    const backend = new HeadlessRenderBackend();
    const game = createGame({ mode: "test" })
      .insertResource(RenderBackendResource, backend)
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .start();

    // Camera far from world origin at (250, 8, -180) looking at (250, 0, -190)
    game.world.spawn(
      ...camera3D({
        transform: Transform.fromXYZ(250, 8, -180).lookingAt(250, 0, -190),
        projection: { type: "perspective", fovY: Math.PI / 3, near: 0.1, far: 500 }
      })
    );
    game.frame(1 / 60);

    const cam = backend.lastPacket!.cameras[0]!;
    const lightVP = computeDirectionalShadowMatrix(cam, new Vec3(-0.3, -1, -0.4).normalize());

    function projectPoint(p: Vec3): { x: number, y: number, z: number } {
      const d = lightVP.data;
      const cx = d[0]! * p.x + d[4]! * p.y + d[8]! * p.z + d[12]!;
      const cy = d[1]! * p.x + d[5]! * p.y + d[9]! * p.z + d[13]!;
      const cz = d[2]! * p.x + d[6]! * p.y + d[10]! * p.z + d[14]!;
      const cw = d[3]! * p.x + d[7]! * p.y + d[11]! * p.z + d[15]!;
      return { x: cx / cw, y: cy / cw, z: cz / cw };
    }

    // Target right in front of the camera MUST be inside shadow NDC [-1, 1] x [-1, 1] x [0, 1]
    const nearTarget = projectPoint(new Vec3(250, 1, -190));
    expect(Math.abs(nearTarget.x)).toBeLessThan(1);
    expect(Math.abs(nearTarget.y)).toBeLessThan(1);
    expect(nearTarget.z).toBeGreaterThan(0);
    expect(nearTarget.z).toBeLessThan(1);

    // World origin (0, 0, 0) is ~314 units away and should NOT be inside this camera's shadow frustum
    const origin = projectPoint(new Vec3(0, 0, 0));
    expect(Math.abs(origin.x) > 1 || Math.abs(origin.y) > 1).toBe(true);
  });

  it("computes sprite anchor pivot, UV rect, and flipX/flipY accurately (#9)", () => {
    const baseMat = Mat4.fromTRS([10, 20, 0], Quat.identity(), [1, 1, 1]);
    // anchor=(0,0) bottom-left with width=4, height=2 -> quad center moves to (10+2, 20+1) = (12, 21)
    const matBL = buildSpriteModelMatrix({
      textureHandle: 0 as any,
      modelMatrix: baseMat,
      z: 0,
      color: Color.white(),
      width: 4,
      height: 2,
      anchor: new Vec2(0, 0)
    });
    expect(matBL[0]).toBeCloseTo(4);
    expect(matBL[5]).toBeCloseTo(2);
    expect(matBL[12]).toBeCloseTo(12);
    expect(matBL[13]).toBeCloseTo(21);

    // anchor=(1,1) top-right -> quad center moves to (10-2, 20-1) = (8, 19)
    const matTR = buildSpriteModelMatrix({
      textureHandle: 0 as any,
      modelMatrix: baseMat,
      z: 0,
      color: Color.white(),
      width: 4,
      height: 2,
      anchor: new Vec2(1, 1)
    });
    expect(matTR[12]).toBeCloseTo(8);
    expect(matTR[13]).toBeCloseTo(19);

    // Verify rotated sprite pivots around anchor=(0,0): 90deg CCW around Z maps local (+2, +1) -> (-1, +2)
    const rotMat = Mat4.fromTRS([10, 20, 0], Quat.fromAxisAngle([0, 0, 1], Math.PI / 2), [1, 1, 1]);
    const matRotBL = buildSpriteModelMatrix({
      textureHandle: 0 as any,
      modelMatrix: rotMat,
      z: 0,
      color: Color.white(),
      width: 4,
      height: 2,
      anchor: new Vec2(0, 0)
    });
    expect(matRotBL[12]).toBeCloseTo(9, 4);
    expect(matRotBL[13]).toBeCloseTo(22, 4);

    // Verify NativeGpuRenderBackend packs uvRect + flipX + flipY into material[11..15]
    let capturedMat: Float32Array | null = null;
    const mockGpu: NativeHostGpuBinding = {
      isAvailable: () => true,
      uploadMesh: () => true,
      uploadTexture: () => true,
      beginFrame: () => true,
      drawMesh(_id, _model, mat) {
        capturedMat = new Float32Array(mat);
      },
      drawGizmoLines() {},
      endFrame() {}
    };
    const backend = new NativeGpuRenderBackend(mockGpu);
    const game = createGame({ mode: "test" })
      .insertResource(RenderBackendResource, backend)
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .start();

    game.world.spawn(Camera2D({ zoom: 1 }), Transform.fromXYZ(0, 0, 0));
    game.world.spawn(
      Sprite({
        width: 10,
        height: 20,
        anchor: new Vec2(0.25, 0.75),
        uvRect: new Vec4(0.25, 0.5, 0.75, 1.0),
        flipX: true,
        flipY: true
      }),
      Transform.fromXYZ(0, 0, 0)
    );
    game.frame(1 / 60);

    expect(capturedMat).not.toBeNull();
    expect(capturedMat![9]).toBe(1); // unlit
    expect(capturedMat![11]).toBe(1); // clamped sub-rect sampling
    expect(capturedMat![12]).toBeCloseTo(0.75); // flipX swaps u0/u1
    expect(capturedMat![13]).toBeCloseTo(1.0); // flipY swaps v0/v1
    expect(capturedMat![14]).toBeCloseTo(0.25);
    expect(capturedMat![15]).toBeCloseTo(0.5);
  });

  it("packs multiple directional lights, colored point lights, colored spot lights, and off-frustum shadow casters (#9)", () => {
    let capturedLights: Float32Array | null = null;
    const capturedFlags: number[] = [];
    const mockGpu: NativeHostGpuBinding = {
      isAvailable: () => true,
      uploadMesh: () => true,
      uploadTexture: () => true,
      beginFrame(_r, _g, _b, _a, _vp, _lvp, _cam, lights) {
        capturedLights = new Float32Array(lights);
        return true;
      },
      drawMesh(_id, _model, _mat, _tex, _cast, flags) {
        capturedFlags.push(flags ?? 0);
      },
      drawGizmoLines() {},
      endFrame() {}
    };

    const backend = new NativeGpuRenderBackend(mockGpu);
    const game = createGame({ mode: "test" })
      .insertResource(RenderBackendResource, backend)
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .start();

    const assets = game.world.requireResource(AssetServer);
    const cube = assets.add(Mesh, createCubeMesh(1));
    const mat = assets.add(Material, StandardMaterial());

    game.world.spawn(
      ...camera3D({
        transform: Transform.fromXYZ(0, 2, 6).lookingAt(0, 0, 0),
        msaa: true,
        shadowDistance: 72,
        fog: { mode: "exp2", color: Color.linear(0.2, 0.4, 0.6), density: 0.15 },
        environment: 0xfa012345,
        environmentIntensity: 0.75,
        skybox: false,
        colorGrading: { exposure: 1.4, saturation: 0.75 },
        tonemapping: "aces"
      })
    );

    // 2 directional lights: index 0 has shadows=false, index 1 has shadows=true -> shadowDirIndex should be 1!
    game.world.spawn(
      DirectionalLight({ color: Color.linear(0.2, 0.4, 0.8), illuminance: 5000, shadows: false }),
      Transform.lookingAt(1, -1, 0)
    );
    game.world.spawn(
      DirectionalLight({ color: Color.linear(1.0, 0.9, 0.7), illuminance: 20000, shadows: true }),
      Transform.lookingAt(0, -1, -0.5)
    );

    // 2 colored point lights
    game.world.spawn(
      PointLight({ color: Color.linear(1, 0.1, 0.2), intensity: 1600, range: 12 }),
      Transform.fromXYZ(-3, 2, 0)
    );
    game.world.spawn(
      PointLight({ color: Color.linear(0.1, 0.3, 1.0), intensity: 800, range: 18, shadows: true }),
      Transform.fromXYZ(3, 2, 0)
    );

    // 1 colored spot light pointing straight down -Y (non-collinear up vector [0, 0, 1])
    game.world.spawn(
      SpotLight({ color: Color.linear(0.2, 1.0, 0.3), intensity: 1600, range: 20, innerAngle: 0.3, outerAngle: 0.5, shadows: true }),
      Transform.fromXYZ(0, 5, 0).lookingAt(0, 0, 0, [0, 0, 1])
    );

    // Visible receiver + off-frustum shadow caster behind camera
    game.world.spawn(Mesh3D({ mesh: cube }), MeshMaterial({ material: mat }), Transform.fromXYZ(0, 0, 0), ReceiveShadows());
    game.world.spawn(Mesh3D({ mesh: cube }), MeshMaterial({ material: mat }), Transform.fromXYZ(0, 2, 20), CastShadows());

    game.frame(1 / 60);

    expect(capturedLights).not.toBeNull();
    expect(capturedLights!.length).toBe(GPU_LIGHTS_FLOAT_COUNT);
    // counts_and_shadow [8..11]: dir=2, point=2, spot=1, shadowDirIndex=1
    expect(capturedLights![400]).toBeCloseTo(0.2);
    expect(capturedLights![403]).toBe(3);
    expect(capturedLights![406]).toBeCloseTo(0.15);
    expect(capturedLights![8]).toBe(2);
    expect(capturedLights![9]).toBe(2);
    expect(capturedLights![10]).toBe(1);
    expect(capturedLights![11]).toBe(1);
    // post_grading [12..14]
    expect(capturedLights![12]).toBeCloseTo(1.4);
    expect(capturedLights![13]).toBeCloseTo(0.75);
    expect(capturedLights![14]).toBe(2); // aces
    // point_color[0] [80..83]: (1, 0.1, 0.2, 1600/800=2)
    expect(capturedLights![80]).toBeCloseTo(1.0);
    expect(capturedLights![81]).toBeCloseTo(0.1);
    expect(capturedLights![82]).toBeCloseTo(0.2);
    expect(capturedLights![83]).toBeCloseTo(2.0);
    // point_color[1] [84..87]: (0.1, 0.3, 1.0, 800/800=1)
    expect(capturedLights![84]).toBeCloseTo(0.1);
    expect(capturedLights![85]).toBeCloseTo(0.3);
    expect(capturedLights![86]).toBeCloseTo(1.0);
    expect(capturedLights![87]).toBeCloseTo(1.0);
    // spot_pos[0] [112..115], spot_dir_inner[0] [144..147], spot_color_outer[0] [176..179]
    expect(capturedLights![113]).toBeCloseTo(5.0);
    expect(capturedLights![115]).toBeCloseTo(20.0);
    expect(capturedLights![145]).toBeCloseTo(-1.0, 4); // looking down -Y
    expect(capturedLights![147]).toBeCloseTo(Math.cos(0.3), 4);
    expect(capturedLights![176]).toBeCloseTo(0.4, 4); // 0.2 * (1600/800)
    expect(capturedLights![177]).toBeCloseTo(2.0, 4); // 1.0 * 2
    expect(capturedLights![178]).toBeCloseTo(0.6, 4); // 0.3 * 2
    expect(capturedLights![179]).toBeCloseTo(Math.cos(0.5), 4);

    expect(new Uint32Array(capturedLights!.buffer)[208]).toBe(0xfa012345);
    expect(Array.from(capturedLights!.subarray(209, 212))).toEqual([0.75, 0, 1]);
    // Three cascades, six faces for the second point light and the first spot.
    expect(Array.from(capturedLights!.subarray(228, 232))).toEqual([10, 4, 1, 0]);
    expect(capturedLights![232]).toBeLessThan(capturedLights![233]!);
    expect(capturedLights![233]).toBeLessThan(capturedLights![234]!);
    expect(capturedLights![234]).toBeCloseTo(72);
    const views = Array.from({ length: 10 }, (_, i) => capturedLights!.slice(240 + i * 16, 256 + i * 16));
    expect(views.every(view => view.every(Number.isFinite))).toBe(true);
    expect(new Set(views.map(view => view.join(","))).size).toBe(10);

    // Off-frustum caster submitted as SHADOW_ONLY
    expect(capturedFlags).toContain(GPU_DRAW_FLAG_SHADOW_ONLY);
  });

  it("validates packMeshVertices buffers, retries failed GPU uploads, and invokes backend deletion hooks (#9)", () => {
    const valid = createCubeMesh(1);
    expect(() => packMeshVertices({ ...valid, positions: new Float32Array(3) })).toThrow(RangeError);
    expect(() => packMeshVertices({ ...valid, normals: new Float32Array(3) })).toThrow(RangeError);
    expect(() => packMeshVertices({ ...valid, uvs: new Float32Array(2) })).toThrow(RangeError);
    expect(() => packMeshVertices({ ...valid, vertexCount: -1 })).toThrow(RangeError);

    let failMeshOnce = true;
    let failTexOnce = true;
    let failSpriteQuadOnce = true;
    let meshUploadAttempts = 0;
    let texUploadAttempts = 0;
    let spriteQuadAttempts = 0;
    let spriteDraws = 0;
    const deletedMeshes: number[] = [];
    const deletedTextures: number[] = [];

    const mockGpu: NativeHostGpuBinding = {
      isAvailable: () => true,
      uploadMesh(id) {
        if(id === 0xfffffffe) {
          spriteQuadAttempts++;
          if(failSpriteQuadOnce) {
            failSpriteQuadOnce = false;
            return false;
          }
          return true;
        }
        meshUploadAttempts++;
        if(failMeshOnce) {
          failMeshOnce = false;
          return false;
        }
        return true;
      },
      uploadTexture() {
        texUploadAttempts++;
        if(failTexOnce) {
          failTexOnce = false;
          return false;
        }
        return true;
      },
      deleteMesh(id) {
        deletedMeshes.push(id);
        return true;
      },
      deleteTexture(id) {
        deletedTextures.push(id);
        return true;
      },
      beginFrame: () => true,
      drawMesh(id) {
        if(id === 0xfffffffe) spriteDraws++;
      },
      drawGizmoLines() {},
      endFrame() {}
    };

    const backend = new NativeGpuRenderBackend(mockGpu);
    const game = createGame({ mode: "test" })
      .insertResource(RenderBackendResource, backend)
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .start();

    const assets = game.world.requireResource(AssetServer);
    const meshStore = game.world.requireResource(Assets(Mesh));
    const texStore = game.world.requireResource(Assets(Texture));

    const cubeH = assets.add(Mesh, createCubeMesh(1));
    const texH = assets.add(Texture, createCheckerboardTexture(4, 2));
    const matH = assets.add(Material, StandardMaterial({ baseColorTexture: texH }));

    // Also test invalid texture rejection directly
    expect(backend.uploadTexture(texH, { width: 4, height: 4, pixels: new Uint8Array(4) })).toBe(false);
    expect(backend.uploadTexture(0 as any, createCheckerboardTexture(4, 2))).toBe(false);

    game.world.spawn(Camera2D({ zoom: 1 }), Transform.fromXYZ(0, 0, 0));
    game.world.spawn(Mesh3D({ mesh: cubeH }), MeshMaterial({ material: matH }), Transform.fromXYZ(0, 0, 0));
    game.world.spawn(Sprite({ texture: texH, width: 10, height: 10 }), Transform.fromXYZ(0, 0, 0));

    // Frame 1: first mesh, texture, and sprite quad uploads fail -> must NOT cache success or draw sprite quad!
    game.frame(1 / 60);
    expect(meshUploadAttempts).toBe(1);
    expect(texUploadAttempts).toBe(1);
    expect(spriteQuadAttempts).toBe(1);
    expect(spriteDraws).toBe(0);

    // Frame 2: automatic retry succeeds for mesh, texture, AND sprite quad!
    game.frame(1 / 60);
    expect(meshUploadAttempts).toBe(2);
    expect(texUploadAttempts).toBe(2);
    expect(spriteQuadAttempts).toBe(2);
    expect(spriteDraws).toBe(1);

    // Frame 3: no redundant re-uploads once succeeded
    game.frame(1 / 60);
    expect(meshUploadAttempts).toBe(2);
    expect(texUploadAttempts).toBe(2);
    expect(spriteQuadAttempts).toBe(2);
    expect(spriteDraws).toBe(2);

    // Staging succeeds but submission fails. Retry the entire batch exactly once.
    let submits = 0;
    mockGpu.beginUploads = () => true;
    mockGpu.endUploads = commit => commit && ++submits > 1;
    const extraMesh = assets.add(Mesh, createCubeMesh(2));
    const extraTex = assets.add(Texture, createCheckerboardTexture(8, 2));
    for(let i = 0; i < 3; i++) game.frame(1 / 60);
    expect(meshUploadAttempts).toBe(4);
    expect(texUploadAttempts).toBe(4);

    // Deletion is synchronous even when the renderer never runs another frame.
    meshStore.retain(cubeH);
    expect(meshStore.release(cubeH)).toBe(false);
    expect(deletedMeshes).toEqual([]);
    expect(meshStore.release(cubeH)).toBe(true);
    expect(texStore.remove(texH)).toBe(true);
    game.destroy();
    expect(deletedMeshes).toEqual([cubeH, extraMesh]);
    expect(deletedTextures).toEqual([texH, extraTex]);
  });

  it("keeps Bloom, ColorGrading, and Tonemapping components accessible for extraction (#9)", () => {
    const backend = new HeadlessRenderBackend();
    const game = createGame({ mode: "test" })
      .insertResource(RenderBackendResource, backend)
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .start();

    game.world.spawn(
      Camera3D({ order: 0 }),
      Transform.fromXYZ(0, 1, 5).lookingAt(0, 0, 0),
      Bloom({ intensity: 0.7, threshold: 1.5 }),
      ColorGrading({ exposure: 1.8, saturation: 0.2 }),
      Tonemapping({ mode: "reinhard" })
    );
    game.frame(1 / 60);

    const cam = backend.lastPacket!.cameras[0]!;
    expect(cam.bloom?.intensity).toBeCloseTo(0.7);
    expect(cam.bloom?.threshold).toBeCloseTo(1.5);
    expect(cam.colorGrading?.exposure).toBeCloseTo(1.8);
    expect(cam.colorGrading?.saturation).toBeCloseTo(0.2);
    expect(cam.tonemapping).toBe("reinhard");
  });

  it("converts screen coordinates to world coordinates with Camera2D.screenToWorld", () => {
    const viewport = { width: 1280, height: 720 };
    const cam = { zoom: 2 };

    // Translated & zoomed 2D camera using Transform-like object
    const tf = {
      position: new Vec3(10, -20, 10),
      rotation: Quat.identity(),
      scale: new Vec3(1, 1, 1)
    };
    const center = Camera2D.screenToWorld(cam, tf, [640, 360], viewport);
    expect(center.x).toBeCloseTo(10, 5);
    expect(center.y).toBeCloseTo(-20, 5);

    const topLeft = Camera2D.screenToWorld(cam, tf, [0, 0], viewport);
    expect(topLeft.x).toBeCloseTo(10 - 320, 5);
    expect(topLeft.y).toBeCloseTo(-20 + 180, 5);

    const bottomRight = Camera2D.screenToWorld(cam, tf, [1280, 720], viewport);
    expect(bottomRight.x).toBeCloseTo(10 + 320, 5);
    expect(bottomRight.y).toBeCloseTo(-20 - 180, 5);

    // Rotated 90 degrees CCW around Z using live ECS GlobalTransform
    const game = createGame({ mode: "test" })
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .start();
    const camEntity = game.world.spawn(
      Camera2D({ zoom: 1 }),
      Transform({
        position: [0, 0, 10],
        rotation: Quat.fromAxisAngle([0, 0, 1], Math.PI / 2)
      })
    );
    game.frame(1 / 60);

    const camView = game.world.get(camEntity, Camera2D)!;
    const gtView = game.world.get(camEntity, GlobalTransform)!;
    const rightEdge = Camera2D.screenToWorld(camView, gtView, [1280, 360], viewport);
    expect(rightEdge.x).toBeCloseTo(0, 4);
    expect(rightEdge.y).toBeCloseTo(640, 4);
  });

  it("unprojects perspective and orthographic rays with Camera3D.screenToRay", () => {
    const viewport = { width: 1280, height: 720 };
    const aspect = viewport.width / viewport.height;

    const game = createGame({ mode: "test" })
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .start();

    // Perspective camera at (3, 4, 10) looking at (0, 0, 0)
    const perspEntity = game.world.spawn(
      ...camera3D({
        transform: Transform.fromXYZ(3, 4, 10).lookingAt(0, 0, 0),
        projection: { type: "perspective", fovY: Math.PI / 3, near: 0.1, far: 100 }
      })
    );
    // Orthographic camera at (0, 5, 10) looking straight down -Z
    const orthoEntity = game.world.spawn(
      ...camera3D({
        transform: Transform.fromXYZ(0, 5, 10),
        projection: { type: "orthographic", scale: 10, near: 0.5, far: 100 }
      })
    );
    game.frame(1 / 60);

    const perspCam = game.world.get(perspEntity, Camera3D)!;
    const perspGt = game.world.get(perspEntity, GlobalTransform)!;
    const centerRay = Camera3D.screenToRay(perspCam, perspGt, [640, 360], viewport);
    expect(centerRay.origin.x).toBeCloseTo(3, 4);
    expect(centerRay.origin.y).toBeCloseTo(4, 4);
    expect(centerRay.origin.z).toBeCloseTo(10, 4);
    const expectedDir = new Vec3(-3, -4, -10).normalize();
    expect(centerRay.direction.x).toBeCloseTo(expectedDir.x, 4);
    expect(centerRay.direction.y).toBeCloseTo(expectedDir.y, 4);
    expect(centerRay.direction.z).toBeCloseTo(expectedDir.z, 4);

    // Off-center perspective ray round-trips back to the exact NDC coordinates
    const screenPt: [number, number] = [960, 180];
    const offRay = Camera3D.screenToRay(perspCam, perspGt, screenPt, viewport);
    const perspVp = Mat4.perspective(perspCam.fovY, aspect, perspCam.near, perspCam.far)
      .multiply(perspGt.matrix.toMat4().invert()!);
    const projected = perspVp.transformPoint(offRay.at(5));
    expect(projected.x).toBeCloseTo((screenPt[0] / viewport.width) * 2 - 1, 4);
    expect(projected.y).toBeCloseTo(1 - (screenPt[1] / viewport.height) * 2, 4);

    // Orthographic ray at top-right corner has parallel -Z direction and offset origin
    const orthoCam = game.world.get(orthoEntity, Camera3D)!;
    const orthoGt = game.world.get(orthoEntity, GlobalTransform)!;
    const orthoRay = Camera3D.screenToRay(orthoCam, orthoGt, [1280, 0], viewport);
    expect(orthoRay.origin.x).toBeCloseTo(10 * aspect, 4);
    expect(orthoRay.origin.y).toBeCloseTo(5 + 10, 4);
    expect(orthoRay.origin.z).toBeCloseTo(10 - 0.5, 4);
    expect(orthoRay.direction.x).toBeCloseTo(0, 5);
    expect(orthoRay.direction.y).toBeCloseTo(0, 5);
    expect(orthoRay.direction.z).toBeCloseTo(-1, 5);
  });
});

function captureMaterialPackets() {
  const packets: Float32Array[] = [];
  const backend = new NativeGpuRenderBackend({
    isAvailable: () => true,
    uploadMesh: () => true,
    uploadTexture: () => true,
    beginFrame: () => true,
    drawMesh(_id, _model, mat) {
      packets.push(mat.slice());
    },
    drawGizmoLines() {},
    endFrame() {}
  });
  const game = createGame({ mode: "test" })
    .insertResource(RenderBackendResource, backend)
    .use(AssetFeature)
    .use(TransformFeature)
    .use(RenderFeature)
    .start();
  const assets = game.world.requireResource(AssetServer);
  const mesh = assets.add(Mesh, createCubeMesh(1));
  return { packets, game, assets, mesh };
}

it("delivers full-width material map handles and resets mask state before drawing a sprite", () => {
  const { packets, game, assets, mesh } = captureMaterialPackets();
  const ids = [0xedeffedd, 0x12345678, 42, 0x8100fffe] as Array<Handle<TextureData>>;
  const material = assets.add(Material, StandardMaterial({
    normalTexture: ids[0],
    metallicRoughnessTexture: ids[1],
    occlusionTexture: ids[2],
    emissiveTexture: ids[3],
    alphaMode: "mask",
    normalScale: 0.25,
    occlusionStrength: 0.75
  }));
  game.world.spawn(Camera3D(), Transform.fromXYZ(0, 0, 5));
  game.world.spawn(Mesh3D({ mesh }), MeshMaterial({ material }));
  game.world.spawn(Sprite());
  game.frame(1 / 60);
  expect(packets.length).toBe(2);
  expect(Array.from(packets[0]!.slice(16, 19))).toEqual([0.25, 0.75, 0.5]);
  expect(Array.from(new Uint32Array(packets[0]!.buffer, 80))).toEqual(ids);
  expect(packets[1]![18]).toBe(-2);
  expect(Array.from(packets[1]!.slice(20))).toEqual([0, 0, 0, 0]);
  game.destroy();
});

it("multiplies per-entity tint without changing the shared material", () => {
  const { packets, game, assets, mesh } = captureMaterialPackets();
  const material = assets.add(Material, StandardMaterial({ baseColor: Color.linear(0.5, 1, 1) }));
  game.world.spawn(Camera3D(), Transform.fromXYZ(0, 0, 5));
  game.world.spawn(Mesh3D({ mesh }), MeshMaterial({ material, tint: Color.linear(0.5, 0, 1, 0.5) }));
  game.world.spawn(Mesh3D({ mesh }), MeshMaterial({ material }));
  game.frame(1 / 60);
  expect(packets.map(packet => Array.from(packet.slice(0, 4)))).toEqual([
    [0.25, 0, 1, 0.5],
    [0.5, 1, 1, 1]
  ]);
  game.destroy();
});

describe("sprite bulk extraction, culling, and drawSprites parity (#147)", () => {
  function makeMockNativeSpriteHost() {
    function extractSprites(
      count: number,
      matrices: Float32Array,
      visible: Uint8Array,
      textures: Uint32Array,
      colors: Float32Array,
      widths: Float32Array,
      heights: Float32Array,
      anchors: Float32Array,
      uvRects: Float32Array,
      flipX: Uint8Array,
      flipY: Uint8Array,
      layers: Uint32Array | null,
      planes: Float32Array,
      camLayers: number,
      camMode: Float32Array,
      outOffset: number,
      outFloats: Float32Array,
      outMeta: Uint32Array,
      outSortKeys: Float32Array
    ): number {
      const is3d = camMode[0]! !== 0;
      const cpx = is3d ? camMode[1]! : 0;
      const cpy = is3d ? camMode[2]! : 0;
      const cpz = is3d ? camMode[3]! : 0;
      const drawFlags = GPU_DRAW_FLAG_DOUBLE_SIDED | GPU_DRAW_FLAG_ALPHA_BLEND;
      let outIdx = outOffset;

      for(let i = 0; i < count; i++) {
        if(!visible[i]) continue;
        const layer = layers ? layers[i]! : 1;
        if((layer & camLayers) === 0) continue;

        const mOff = i * 16;
        const w = widths[i]!;
        const h = heights[i]!;
        const ax = anchors[i * 2]!;
        const ay = anchors[i * 2 + 1]!;
        if(!spriteIntersectsFrustum(matrices, mOff, w, h, ax, ay, planes)) continue;

        const ox = (0.5 - ax) * w;
        const oy = (0.5 - ay) * h;
        const m0 = matrices[mOff]!, m1 = matrices[mOff + 1]!, m2 = matrices[mOff + 2]!;
        const m4 = matrices[mOff + 4]!, m5 = matrices[mOff + 5]!, m6 = matrices[mOff + 6]!;
        const cx = matrices[mOff + 12]! + m0 * ox + m4 * oy;
        const cy = matrices[mOff + 13]! + m1 * ox + m5 * oy;
        const cz = matrices[mOff + 14]! + m2 * ox + m6 * oy;

        const fOff = outIdx * 24;
        outFloats[fOff + 0] = m0 * w;
        outFloats[fOff + 1] = m1 * w;
        outFloats[fOff + 2] = m2 * w;
        outFloats[fOff + 3] = matrices[mOff + 3]! * w;
        outFloats[fOff + 4] = m4 * h;
        outFloats[fOff + 5] = m5 * h;
        outFloats[fOff + 6] = m6 * h;
        outFloats[fOff + 7] = matrices[mOff + 7]! * h;
        outFloats[fOff + 8] = matrices[mOff + 8]!;
        outFloats[fOff + 9] = matrices[mOff + 9]!;
        outFloats[fOff + 10] = matrices[mOff + 10]!;
        outFloats[fOff + 11] = matrices[mOff + 11]!;
        outFloats[fOff + 12] = cx;
        outFloats[fOff + 13] = cy;
        outFloats[fOff + 14] = cz;
        outFloats[fOff + 15] = matrices[mOff + 15]!;

        const cOff = i * 4;
        outFloats[fOff + 16] = colors[cOff]!;
        outFloats[fOff + 17] = colors[cOff + 1]!;
        outFloats[fOff + 18] = colors[cOff + 2]!;
        outFloats[fOff + 19] = colors[cOff + 3]!;

        const uOff = i * 4;
        const ru0 = uvRects[uOff]!, rv0 = uvRects[uOff + 1]!, ru1 = uvRects[uOff + 2]!, rv1 = uvRects[uOff + 3]!;
        const fx = flipX[i]! !== 0;
        const fy = flipY[i]! !== 0;
        outFloats[fOff + 20] = fx ? ru1 : ru0;
        outFloats[fOff + 21] = fy ? rv1 : rv0;
        outFloats[fOff + 22] = fx ? ru0 : ru1;
        outFloats[fOff + 23] = fy ? rv0 : rv1;

        const metaOff = outIdx * 2;
        outMeta[metaOff] = textures[i]!;
        outMeta[metaOff + 1] = drawFlags;

        if(is3d) {
          const dx = matrices[mOff + 12]! - cpx;
          const dy = matrices[mOff + 13]! - cpy;
          const dz = matrices[mOff + 14]! - cpz;
          outSortKeys[outIdx] = -(dx * dx + dy * dy + dz * dz);
        } else {
          outSortKeys[outIdx] = matrices[mOff + 14]!;
        }
        outIdx++;
      }
      return outIdx;
    }

    function sortPackedSprites(count: number, floats: Float32Array, meta: Uint32Array, sortKeys: Float32Array): void {
      if(count <= 1) return;
      const order = Array.from({ length: count }, (_, i) => i);
      order.sort((a, b) => sortKeys[a]! - sortKeys[b]! || a - b);
      const tmpF = new Float32Array(count * 24);
      const tmpM = new Uint32Array(count * 2);
      const tmpK = new Float32Array(count);
      for(let i = 0; i < count; i++) {
        const src = order[i]!;
        tmpF.set(floats.subarray(src * 24, src * 24 + 24), i * 24);
        tmpM[i * 2] = meta[src * 2]!;
        tmpM[i * 2 + 1] = meta[src * 2 + 1]!;
        tmpK[i] = sortKeys[src]!;
      }
      floats.set(tmpF);
      meta.set(tmpM);
      sortKeys.set(tmpK);
    }

    return { extractSprites, sortPackedSprites };
  }

  function withMockHost<T>(mock: Partial<NativeHostGlobal>, fn: () => T): T {
    const g = globalThis as { __partsAndPatternsHost?: NativeHostGlobal };
    const prev = g.__partsAndPatternsHost;
    g.__partsAndPatternsHost = mock as NativeHostGlobal;
    try {
      return fn();
    } finally {
      if(prev === undefined) delete g.__partsAndPatternsHost;
      else g.__partsAndPatternsHost = prev;
    }
  }

  it("culls offscreen, edge-straddling, rotated, scaled, and anchored sprites for Camera2D", () => {
    const backend = new HeadlessRenderBackend();
    const game = createGame({ mode: "test" })
      .insertResource(RenderBackendResource, backend)
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .start();

    // Default test viewport is 1280x720 => halfW=640, halfH=360 at zoom=1, near=-1000, far=1000
    game.world.spawn(Camera2D({ zoom: 1 }), Transform.fromXYZ(0, 0, 0));

    // Inside (z=1)
    game.world.spawn(Sprite({ width: 40, height: 40 }), Transform.fromXYZ(0, 0, 1));
    // Completely outside right/left/top/bottom/near/far
    game.world.spawn(Sprite({ width: 40, height: 40 }), Transform.fromXYZ(2000, 0, 0));
    game.world.spawn(Sprite({ width: 40, height: 40 }), Transform.fromXYZ(-2000, 0, 0));
    game.world.spawn(Sprite({ width: 40, height: 40 }), Transform.fromXYZ(0, 2000, 0));
    game.world.spawn(Sprite({ width: 40, height: 40 }), Transform.fromXYZ(0, -2000, 0));
    game.world.spawn(Sprite({ width: 40, height: 40 }), Transform.fromXYZ(0, 0, 2000));
    game.world.spawn(Sprite({ width: 40, height: 40 }), Transform.fromXYZ(0, 0, -2000));

    // Straddling right edge: [630, 730] overlaps 640 (z=2)
    game.world.spawn(Sprite({ width: 100, height: 20 }), Transform.fromXYZ(680, 0, 2));
    // Unrotated outside right edge: [650, 750] (culled)
    game.world.spawn(Sprite({ width: 100, height: 100 }), Transform.fromXYZ(700, 0, 0));
    // Rotated 45deg at same center (700, 0): half-extent = 50*(sqrt(2)) ~= 70.71 => reaches 629.29 < 640 (z=3)
    game.world.spawn(
      Sprite({ width: 100, height: 100 }),
      Transform({ position: [700, 0, 3], rotation: Quat.fromAxisAngle([0, 0, 1], Math.PI / 4) })
    );

    // Scaled down outside right edge: [645, 655] (culled)
    game.world.spawn(Sprite({ width: 10, height: 10 }), Transform({ position: [650, 0, 0], scale: [1, 1, 1] }));
    // Scaled up straddling right edge: [630, 670] (z=4)
    game.world.spawn(Sprite({ width: 10, height: 10 }), Transform({ position: [650, 0, 4], scale: [4, 4, 1] }));

    // Anchor (0,0) with offscreen origin (-645, 0): quad spans [-645, -545] -> VISIBLE (z=5)
    game.world.spawn(Sprite({ width: 100, height: 20, anchor: [0, 0] }), Transform.fromXYZ(-645, 0, 5));
    // Anchor (1,1) with same offscreen origin (-645, 0): quad spans [-745, -645] -> CULLED
    game.world.spawn(Sprite({ width: 100, height: 20, anchor: [1, 1] }), Transform.fromXYZ(-645, 0, 0));
    // Anchor (1,1) with offscreen origin (700, 0): quad spans [600, 700] -> VISIBLE (z=6)
    game.world.spawn(Sprite({ width: 100, height: 20, anchor: [1, 1] }), Transform.fromXYZ(700, 0, 6));
    // Anchor (2, 0.5) with ONSCREEN origin (-600, 0): quad spans [-800, -700] -> CULLED
    game.world.spawn(Sprite({ width: 100, height: 20, anchor: [2, 0.5] }), Transform.fromXYZ(-600, 0, 0));

    // Hidden sprite at origin -> CULLED
    game.world.spawn(Sprite({ width: 40, height: 40 }), Transform.fromXYZ(0, 0, 0), Visibility({ mode: "hidden" }));

    game.frame(1 / 60);

    const pass = backend.lastPacket!.cameraPasses![0]!;
    expect(pass.sprites.map(s => s.z)).toEqual([1, 2, 3, 4, 5, 6]);
    const stats = game.world.requireResource(RenderStats);
    expect(stats.visibleSprites).toBe(6);
    expect(stats.drawCalls).toBe(6);
    expect(stats.triangles).toBe(12);
    game.destroy();
  });

  it("culls offscreen sprites for Camera3D including anchors, rotation, and distance sorting", () => {
    const backend = new HeadlessRenderBackend();
    const game = createGame({ mode: "test" })
      .insertResource(RenderBackendResource, backend)
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .start();

    // Camera at (0, 0, 5) looking down -Z with FOV 60 deg (at z=0, halfH = 5*tan(30) ~= 2.887, halfW ~= 5.132)
    game.world.spawn(
      ...camera3D({
        transform: Transform.fromXYZ(0, 0, 5).lookingAt(0, 0, 0),
        projection: { type: "perspective", fovY: Math.PI / 3, near: 0.1, far: 100 }
      })
    );

    // Visible center (distance 5)
    game.world.spawn(Sprite({ width: 1, height: 1 }), Transform.fromXYZ(0, 0, 0));
    // Visible farther away (distance 15 -> sorted BEFORE distance 5)
    game.world.spawn(Sprite({ width: 1, height: 1 }), Transform.fromXYZ(0, 0, -10));
    // Behind camera (culled)
    game.world.spawn(Sprite({ width: 1, height: 1 }), Transform.fromXYZ(0, 0, 10));
    // Far to the side (culled)
    game.world.spawn(Sprite({ width: 1, height: 1 }), Transform.fromXYZ(50, 0, 0));
    // Offscreen origin at (-6, 0, 0), width=4, anchor=(0,0) -> spans [-6, -2] (reaches inside -5.132 -> visible!)
    game.world.spawn(Sprite({ width: 4, height: 1, anchor: [0, 0] }), Transform.fromXYZ(-6, 0, 0));
    // Same origin (-6, 0, 0), width=4, anchor=(1,1) -> spans [-10, -6] (culled!)
    game.world.spawn(Sprite({ width: 4, height: 1, anchor: [1, 1] }), Transform.fromXYZ(-6, 0, 0));
    // Unrotated square width=2 at (6.2, 0, 0) spans [5.2, 7.2] (culled!)
    game.world.spawn(Sprite({ width: 2, height: 2 }), Transform.fromXYZ(6.2, 0, 0));
    // Rotated 45deg square width=2 at (6.2, 0, 0) reaches 6.2 - sqrt(2) ~= 4.786 < 5.132 (visible!)
    game.world.spawn(
      Sprite({ width: 2, height: 2 }),
      Transform({ position: [6.2, 0, 0], rotation: Quat.fromAxisAngle([0, 0, 1], Math.PI / 4) })
    );

    game.frame(1 / 60);

    const pass = backend.lastPacket!.cameraPasses![0]!;
    expect(pass.sprites.length).toBe(4);
    // Back-to-front ordering: z=-10 (d=15) comes first, z=0 center (d=5) comes last
    expect(pass.sprites[0]!.z).toBeCloseTo(-10);
    expect(pass.sprites[3]!.z).toBeCloseTo(0);
    expect(pass.sprites[3]!.modelMatrix.data[12]).toBeCloseTo(0);
    game.destroy();
  });

  it("matches drawSprites packed fast path with drawMesh fallback across cameras, layers, anchors, UVs, flips, and colors", () => {
    interface RecordedDraw {
      model: number[],
      color: number[],
      uv: number[],
      texId: number,
      flags: number
    }

    function runScene(useDrawSprites: boolean) {
      const passes: RecordedDraw[][] = [];
      let current: RecordedDraw[] = [];
      const mockGpu: NativeHostGpuBinding = {
        isAvailable: () => true,
        uploadMesh: () => true,
        uploadTexture: () => true,
        beginFrame: () => {
          current = [];
          passes.push(current);
          return true;
        },
        beginCamera: () => {
          current = [];
          passes.push(current);
          return true;
        },
        drawMesh(meshId, model, mat, texId = 0, _cast = false, flags = 0) {
          if(meshId !== 0xfffffffe) return;
          current.push({
            model: Array.from(model),
            color: [mat[0]!, mat[1]!, mat[2]!, mat[3]!],
            uv: [mat[12]!, mat[13]!, mat[14]!, mat[15]!],
            texId,
            flags
          });
        },
        drawGizmoLines() {},
        endFrame() {}
      };
      if(useDrawSprites) {
        mockGpu.drawSprites = (meshId, count, floats, meta) => {
          expect(meshId).toBe(0xfffffffe);
          expect(floats.length).toBe(count * 24);
          expect(meta.length).toBe(count * 2);
          for(let i = 0; i < count; i++) {
            const fOff = i * 24;
            current.push({
              model: Array.from(floats.subarray(fOff, fOff + 16)),
              color: Array.from(floats.subarray(fOff + 16, fOff + 20)),
              uv: Array.from(floats.subarray(fOff + 20, fOff + 24)),
              texId: meta[i * 2]!,
              flags: meta[i * 2 + 1]!
            });
          }
        };
      }

      const backend = new NativeGpuRenderBackend(mockGpu);
      const game = createGame({ mode: "test" })
        .insertResource(RenderBackendResource, backend)
        .use(AssetFeature)
        .use(TransformFeature)
        .use(RenderFeature)
        .start();

      const assets = game.world.requireResource(AssetServer);
      const texA = assets.add(Texture, createCheckerboardTexture(4, 2));
      const texB = assets.add(Texture, createCheckerboardTexture(8, 2));

      // Camera 0: 2D on layer 1 (mask 1)
      game.world.spawn(Camera2D({ order: 0, zoom: 1 }), Transform.fromXYZ(0, 0, 0), RenderLayers({ mask: 1 }));
      // Camera 1: 3D on layer 2 (mask 2)
      game.world.spawn(
        ...camera3D({ order: 1, transform: Transform.fromXYZ(0, 0, 8).lookingAt(0, 0, 0) }),
        RenderLayers({ mask: 2 })
      );

      // Default layer (no RenderLayers component -> mask 1, separate archetype!)
      game.world.spawn(
        Sprite({
          texture: texA,
          width: 32,
          height: 16,
          color: Color.linear(0.2, 0.4, 0.8, 0.6),
          anchor: [0, 0],
          uvRect: [0.1, 0.2, 0.9, 0.8],
          flipX: true,
          flipY: false
        }),
        Transform({ position: [10, 20, 5], rotation: Quat.fromAxisAngle([0, 0, 1], 0.35), scale: [1.5, 0.75, 1] })
      );
      // Explicit layer 1, lower Z (should sort before z=5)
      game.world.spawn(
        Sprite({
          texture: texB,
          width: 24,
          height: 48,
          color: Color.linear(1, 0.5, 0.25, 1),
          anchor: [1, 1],
          uvRect: [0.25, 0.5, 0.75, 1.0],
          flipX: false,
          flipY: true
        }),
        Transform.fromXYZ(-15, 5, -2),
        RenderLayers({ mask: 1 })
      );
      // Layer 1 offscreen (culled)
      game.world.spawn(Sprite({ texture: texA, width: 10, height: 10 }), Transform.fromXYZ(5000, 0, 0), RenderLayers({ mask: 1 }));
      // Layer 1 hidden (culled)
      game.world.spawn(Sprite({ texture: texA, width: 10, height: 10 }), Transform.fromXYZ(0, 0, 0), RenderLayers({ mask: 1 }), Visibility({ mode: "hidden" }));
      // Layer 2 (only visible to 3D camera), near and far for back-to-front ordering
      game.world.spawn(
        Sprite({ texture: texB, width: 2, height: 2, color: Color.linear(0, 1, 0, 0.5), flipX: true, flipY: true }),
        Transform.fromXYZ(0, 0, 2),
        RenderLayers({ mask: 2 })
      );
      game.world.spawn(
        Sprite({ texture: texA, width: 3, height: 1, color: Color.linear(1, 0, 1, 0.9) }),
        Transform.fromXYZ(0, 0, -4),
        RenderLayers({ mask: 2 })
      );
      // Layer 2 offscreen behind 3D camera (culled)
      game.world.spawn(Sprite({ texture: texA, width: 1, height: 1 }), Transform.fromXYZ(0, 0, 20), RenderLayers({ mask: 2 }));

      let capturedPacket: import("../src/render/index.ts").RenderFramePacket | null = null;
      game.world.requireResource(RenderGraphResource).insertBefore("SubmitFrame", {
        name: "CapturePacket",
        run(packet) { capturedPacket = packet; }
      });

      if(useDrawSprites) {
        withMockHost(makeMockNativeSpriteHost(), () => game.frame(1 / 60));
      } else {
        game.frame(1 / 60);
      }

      const stats = { ...game.world.requireResource(RenderStats) };
      game.destroy();
      return { passes, stats, packet: capturedPacket! };
    }

    const packed = runScene(true);
    const fallback = runScene(false);

    // Packed fast path skips allocating JS ExtractedSpriteDraw objects entirely
    expect(packed.packet.sprites.length).toBe(0);
    expect(packed.packet.cameraPasses!.every(p => p.sprites.length === 0)).toBe(true);
    expect(packed.packet.cameraPasses![0]!.packedSprites?.count).toBe(2);
    expect(packed.packet.cameraPasses![1]!.packedSprites?.count).toBe(2);

    // Stats match exactly
    expect(packed.stats).toEqual(fallback.stats);
    expect(packed.stats.visibleSprites).toBe(4);
    expect(packed.stats.drawCalls).toBe(4);
    expect(packed.stats.triangles).toBe(8);

    // Exact draw-by-draw parity for both cameras
    expect(packed.passes.length).toBe(2);
    expect(fallback.passes.length).toBe(2);
    for(let ci = 0; ci < 2; ci++) {
      const a = packed.passes[ci]!;
      const b = fallback.passes[ci]!;
      expect(a.length).toBe(b.length);
      expect(a.length).toBe(2);
      for(let i = 0; i < a.length; i++) {
        expect(a[i]!.texId).toBe(b[i]!.texId);
        expect(a[i]!.flags).toBe(b[i]!.flags);
        for(let j = 0; j < 16; j++) expect(a[i]!.model[j]).toBeCloseTo(b[i]!.model[j]!, 5);
        for(let j = 0; j < 4; j++) expect(a[i]!.color[j]).toBeCloseTo(b[i]!.color[j]!, 5);
        for(let j = 0; j < 4; j++) expect(a[i]!.uv[j]).toBeCloseTo(b[i]!.uv[j]!, 5);
      }
    }
  });

  it("falls back to drawMesh when packedSprites are passed to a backend without drawSprites and reuses SpriteScratch buffers", () => {
    const scratch = new SpriteScratch();
    const base0 = scratch.ensurePass(10);
    const floatsBuf = scratch.floats;
    const metaBuf = scratch.meta;
    const keysBuf = scratch.sortKeys;
    expect(base0).toBe(0);
    scratch.commit(4);
    const base1 = scratch.ensurePass(10);
    expect(base1).toBe(4);
    // Warmed-up buffers are reused without reallocating
    expect(scratch.floats).toBe(floatsBuf);
    expect(scratch.meta).toBe(metaBuf);
    expect(scratch.sortKeys).toBe(keysBuf);

    const draws: Array<{ texId: number, flags: number, model12: number, uv0: number }> = [];
    const backend = new NativeGpuRenderBackend({
      isAvailable: () => true,
      uploadMesh: () => true,
      uploadTexture: () => true,
      beginFrame: () => true,
      drawMesh(meshId, model, mat, texId = 0, _cast = false, flags = 0) {
        if(meshId === 0xfffffffe) {
          draws.push({ texId, flags, model12: model[12]!, uv0: mat[12]! });
        }
      },
      drawGizmoLines() {},
      endFrame() {}
    });
    const floats = new Float32Array(24);
    floats[0] = 2; floats[5] = 3; floats[10] = 1; floats[12] = 42; floats[15] = 1;
    floats[16] = 1; floats[17] = 0.5; floats[18] = 0.25; floats[19] = 0.8;
    floats[20] = 0.75; floats[21] = 0; floats[22] = 0.25; floats[23] = 1;
    const meta = new Uint32Array([77, GPU_DRAW_FLAG_DOUBLE_SIDED | GPU_DRAW_FLAG_ALPHA_BLEND]);
    const stats = { drawCalls: 0, triangles: 0, visibleMeshes: 0, visibleSprites: 0, gizmoSegments: 0 };
    backend.renderFrame({
      cameras: [{
        kind: "2d",
        order: 0,
        viewMatrix: Mat4.identity(),
        projectionMatrix: Mat4.identity(),
        viewProjectionMatrix: Mat4.identity(),
        position: new Vec3(),
        clearColor: Color.black()
      }],
      cameraPasses: [{
        camera: {
          kind: "2d",
          order: 0,
          viewMatrix: Mat4.identity(),
          projectionMatrix: Mat4.identity(),
          viewProjectionMatrix: Mat4.identity(),
          position: new Vec3(),
          clearColor: Color.black()
        },
        opaqueMeshes: [],
        transparentMeshes: [],
        sprites: [],
        packedSprites: { count: 1, floats, meta }
      }],
      opaqueMeshes: [],
      transparentMeshes: [],
      sprites: [],
      directionalLights: [],
      pointLights: [],
      ambientColor: Color.black(),
      ambientBrightness: 0,
      gizmoVertices: new Float32Array(0),
      uiBatches: []
    }, stats);
    expect(draws).toEqual([{
      texId: 77,
      flags: GPU_DRAW_FLAG_DOUBLE_SIDED | GPU_DRAW_FLAG_ALPHA_BLEND,
      model12: 42,
      uv0: 0.75
    }]);
    expect(stats.visibleSprites).toBe(1);
    expect(stats.drawCalls).toBe(1);
    expect(stats.triangles).toBe(2);
  });

  it("keeps sprites and active particles on the packed fast path with exact 2D/3D overlap ordering, additive flags, layers, and multiple cameras (#167)", () => {
    interface RecordedDraw {
      model: number[],
      color: number[],
      uv: number[],
      texId: number,
      flags: number
    }

    function runOverlapScene(useDrawSprites: boolean, includeSprites: boolean) {
      const passes: RecordedDraw[][] = [];
      let current: RecordedDraw[] = [];
      const mockGpu: NativeHostGpuBinding = {
        isAvailable: () => true,
        uploadMesh: () => true,
        uploadTexture: () => true,
        beginFrame: () => {
          current = [];
          passes.push(current);
          return true;
        },
        beginCamera: () => {
          current = [];
          passes.push(current);
          return true;
        },
        drawMesh(meshId, model, mat, texId = 0, _cast = false, flags = 0) {
          if(meshId !== 0xfffffffe) return;
          current.push({
            model: Array.from(model),
            color: [mat[0]!, mat[1]!, mat[2]!, mat[3]!],
            uv: [mat[12]!, mat[13]!, mat[14]!, mat[15]!],
            texId,
            flags
          });
        },
        drawGizmoLines() {},
        endFrame() {}
      };
      if(useDrawSprites) {
        mockGpu.drawSprites = (meshId, count, floats, meta) => {
          expect(meshId).toBe(0xfffffffe);
          expect(floats.length).toBe(count * 24);
          expect(meta.length).toBe(count * 2);
          for(let i = 0; i < count; i++) {
            const fOff = i * 24;
            current.push({
              model: Array.from(floats.subarray(fOff, fOff + 16)),
              color: Array.from(floats.subarray(fOff + 16, fOff + 20)),
              uv: Array.from(floats.subarray(fOff + 20, fOff + 24)),
              texId: meta[i * 2]!,
              flags: meta[i * 2 + 1]!
            });
          }
        };
      }

      const backend = new NativeGpuRenderBackend(mockGpu);
      const game = createGame({ mode: "test" })
        .insertResource(RenderBackendResource, backend)
        .use(AssetFeature)
        .use(TransformFeature)
        .use(RenderFeature)
        .start();

      const assets = game.world.requireResource(AssetServer);
      const texSprite = assets.add(Texture, createCheckerboardTexture(4, 2));
      const texParticle = assets.add(Texture, createCheckerboardTexture(8, 2));

      // Camera 0: 2D seeing layer 1
      game.world.spawn(Camera2D({ order: 0, zoom: 1 }), Transform.fromXYZ(0, 0, 0), RenderLayers({ mask: 1 }));
      // Camera 1: 3D seeing layer 2
      game.world.spawn(
        ...camera3D({ order: 1, transform: Transform.fromXYZ(0, 0, 10).lookingAt(0, 0, 0) }),
        RenderLayers({ mask: 2 })
      );

      if(includeSprites) {
        // 2D sprites bracketing particles at z=-1 and z=2
        game.world.spawn(Sprite({ texture: texSprite, width: 10, height: 10 }), Transform.fromXYZ(0, 0, -3), RenderLayers({ mask: 1 }));
        game.world.spawn(Sprite({ texture: texSprite, width: 10, height: 10 }), Transform.fromXYZ(0, 0, 0), RenderLayers({ mask: 1 }));
        game.world.spawn(Sprite({ texture: texSprite, width: 10, height: 10 }), Transform.fromXYZ(0, 0, 5), RenderLayers({ mask: 1 }));
        // 3D sprites bracketing particles at z=-2 (dist 12) and z=3 (dist 7)
        game.world.spawn(Sprite({ texture: texSprite, width: 2, height: 2 }), Transform.fromXYZ(0, 0, -5), RenderLayers({ mask: 2 }));
        game.world.spawn(Sprite({ texture: texSprite, width: 2, height: 2 }), Transform.fromXYZ(0, 0, 1), RenderLayers({ mask: 2 }));
        game.world.spawn(Sprite({ texture: texSprite, width: 2, height: 2 }), Transform.fromXYZ(0, 0, 5), RenderLayers({ mask: 2 }));
      }

      // Layer 1 (2D) alpha particle at z=-1 and additive particle at z=2
      game.world.spawn(
        Transform.fromXYZ(1, 2, -1),
        ParticleEmitter({
          mode: "2d",
          blend: "alpha",
          rate: 0,
          pendingBurst: 1,
          speedMin: 0,
          speedMax: 0,
          gravity: [0, 0, 0],
          sizeMin: 4,
          sizeMax: 4,
          lifetimeMin: 2,
          lifetimeMax: 2,
          startColor: Color.linear(0.9, 0.2, 0.1, 1),
          endColor: Color.linear(0.9, 0.2, 0.1, 1),
          texture: texParticle,
          uvRect: [0.25, 0.25, 0.75, 0.75],
          seed: 7
        }),
        RenderLayers({ mask: 1 })
      );
      game.world.spawn(
        Transform.fromXYZ(-2, 1, 2),
        ParticleEmitter({
          mode: "2d",
          blend: "additive",
          rate: 0,
          pendingBurst: 1,
          speedMin: 0,
          speedMax: 0,
          gravity: [0, 0, 0],
          sizeMin: 6,
          sizeMax: 6,
          lifetimeMin: 2,
          lifetimeMax: 2,
          startColor: Color.linear(0.2, 0.8, 1.0, 0.75),
          endColor: Color.linear(0.2, 0.8, 1.0, 0.75),
          texture: texParticle,
          seed: 11
        }),
        RenderLayers({ mask: 1 })
      );
      // Hidden emitter on layer 1 (must be excluded)
      game.world.spawn(
        Transform.fromXYZ(0, 0, 0),
        ParticleEmitter({ mode: "2d", rate: 0, pendingBurst: 2, speedMin: 0, speedMax: 0, gravity: [0, 0, 0], sizeMin: 2, sizeMax: 2, lifetimeMin: 2, lifetimeMax: 2, texture: texParticle, seed: 13 }),
        RenderLayers({ mask: 1 }),
        Visibility({ mode: "hidden" })
      );

      // Layer 2 (3D) camera-billboarded additive particle at z=-2 and alpha particle at z=3
      game.world.spawn(
        Transform.fromXYZ(0, 0, -2),
        ParticleEmitter({
          mode: "3d",
          billboard: "camera",
          blend: "additive",
          rate: 0,
          pendingBurst: 1,
          speedMin: 0,
          speedMax: 0,
          gravity: [0, 0, 0],
          sizeMin: 3,
          sizeMax: 3,
          lifetimeMin: 2,
          lifetimeMax: 2,
          startColor: Color.linear(1, 0.7, 0.1, 0.9),
          endColor: Color.linear(1, 0.7, 0.1, 0.9),
          texture: texParticle,
          seed: 17
        }),
        RenderLayers({ mask: 2 })
      );
      game.world.spawn(
        Transform.fromXYZ(0, 0, 3),
        ParticleEmitter({
          mode: "3d",
          billboard: "camera",
          blend: "alpha",
          rate: 0,
          pendingBurst: 1,
          speedMin: 0,
          speedMax: 0,
          gravity: [0, 0, 0],
          sizeMin: 2,
          sizeMax: 2,
          lifetimeMin: 2,
          lifetimeMax: 2,
          startColor: Color.linear(0.3, 1, 0.4, 0.8),
          endColor: Color.linear(0.3, 1, 0.4, 0.8),
          texture: texParticle,
          seed: 19
        }),
        RenderLayers({ mask: 2 })
      );
      // Layer 4 (unseen by either camera)
      game.world.spawn(
        Transform.fromXYZ(0, 0, 0),
        ParticleEmitter({ mode: "2d", rate: 0, pendingBurst: 3, speedMin: 0, speedMax: 0, gravity: [0, 0, 0], sizeMin: 1, sizeMax: 1, lifetimeMin: 2, lifetimeMax: 2, texture: texParticle, seed: 23 }),
        RenderLayers({ mask: 4 })
      );

      let capturedPacket: import("../src/render/index.ts").RenderFramePacket | null = null;
      game.world.requireResource(RenderGraphResource).insertBefore("SubmitFrame", {
        name: "CapturePacket",
        run(packet) { capturedPacket = packet; }
      });

      if(useDrawSprites) {
        withMockHost(makeMockNativeSpriteHost(), () => game.frame(1 / 60));
      } else {
        game.frame(1 / 60);
      }

      const stats = { ...game.world.requireResource(RenderStats) };
      game.destroy();
      return { passes, stats, packet: capturedPacket! };
    }

    // 1. Mixed sprites + particles
    const packed = runOverlapScene(true, true);
    const fallback = runOverlapScene(false, true);

    expect(packed.packet.sprites.length).toBe(0);
    expect(packed.packet.cameraPasses!.every(p => p.sprites.length === 0)).toBe(true);
    expect(packed.packet.cameraPasses![0]!.packedSprites?.count).toBe(5);
    expect(packed.packet.cameraPasses![1]!.packedSprites?.count).toBe(5);
    expect(packed.stats).toEqual(fallback.stats);
    expect(packed.stats.visibleSprites).toBe(10);

    const alphaFlags = GPU_DRAW_FLAG_DOUBLE_SIDED | GPU_DRAW_FLAG_ALPHA_BLEND;
    const additiveFlags = alphaFlags | GPU_DRAW_FLAG_ADDITIVE;
    // Verify interleaved Z ordering in 2D: [-3 (sprite), -1 (alpha particle), 0 (sprite), 2 (additive particle), 5 (sprite)]
    expect(packed.passes[0]!.map(d => d.model[14])).toEqual([-3, -1, 0, 2, 5]);
    expect(packed.passes[0]!.map(d => d.flags)).toEqual([alphaFlags, alphaFlags, alphaFlags, additiveFlags, alphaFlags]);
    // Verify interleaved distance ordering in 3D: [-5 (sprite), -2 (additive particle), 1 (sprite), 3 (alpha particle), 5 (sprite)]
    expect(packed.passes[1]!.map(d => d.model[14])).toEqual([-5, -2, 1, 3, 5]);
    expect(packed.passes[1]!.map(d => d.flags)).toEqual([alphaFlags, additiveFlags, alphaFlags, alphaFlags, alphaFlags]);

    for(let ci = 0; ci < 2; ci++) {
      const a = packed.passes[ci]!;
      const b = fallback.passes[ci]!;
      expect(a.length).toBe(b.length);
      for(let i = 0; i < a.length; i++) {
        expect(a[i]!.texId).toBe(b[i]!.texId);
        expect(a[i]!.flags).toBe(b[i]!.flags);
        for(let j = 0; j < 16; j++) expect(a[i]!.model[j]).toBeCloseTo(b[i]!.model[j]!, 5);
        for(let j = 0; j < 4; j++) expect(a[i]!.color[j]).toBeCloseTo(b[i]!.color[j]!, 5);
        for(let j = 0; j < 4; j++) expect(a[i]!.uv[j]).toBeCloseTo(b[i]!.uv[j]!, 5);
      }
    }

    // 2. Particle-only scene (0 sprites, >0 particles)
    const packedOnly = runOverlapScene(true, false);
    const fallbackOnly = runOverlapScene(false, false);

    expect(packedOnly.packet.sprites.length).toBe(0);
    expect(packedOnly.packet.cameraPasses![0]!.packedSprites?.count).toBe(2);
    expect(packedOnly.packet.cameraPasses![1]!.packedSprites?.count).toBe(2);
    expect(packedOnly.stats).toEqual(fallbackOnly.stats);
    expect(packedOnly.stats.visibleSprites).toBe(4);
    for(let ci = 0; ci < 2; ci++) {
      const a = packedOnly.passes[ci]!;
      const b = fallbackOnly.passes[ci]!;
      expect(a.length).toBe(b.length);
      for(let i = 0; i < a.length; i++) {
        expect(a[i]!.texId).toBe(b[i]!.texId);
        expect(a[i]!.flags).toBe(b[i]!.flags);
        for(let j = 0; j < 16; j++) expect(a[i]!.model[j]).toBeCloseTo(b[i]!.model[j]!, 5);
        for(let j = 0; j < 4; j++) expect(a[i]!.color[j]).toBeCloseTo(b[i]!.color[j]!, 5);
        for(let j = 0; j < 4; j++) expect(a[i]!.uv[j]).toBeCloseTo(b[i]!.uv[j]!, 5);
      }
    }
  });
});

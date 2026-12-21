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

import { describe, expect, it } from "bun:test";
import { createGame } from "../src/app/index.ts";
import { AssetFeature, Assets, AssetServer } from "../src/assets/index.ts";
import { Color } from "../src/math/index.ts";
import {
  camera3D,
  createCheckerboardTexture,
  createCubeMesh,
  createPlaneMesh,
  createQuadMesh,
  createSphereMesh,
  DirectionalLight,
  HeadlessRenderBackend,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  packMeshVertices,
  PointLight,
  RenderBackendResource,
  RenderGraphResource,
  RenderFeature,
  RenderStats,
  Sprite,
  StandardMaterial,
  Texture,
  Visibility
} from "../src/render/index.ts";
import { ChildOf, Transform, TransformFeature } from "../src/transform/index.ts";

describe("partsandpatterns/render", () => {
  it("generates procedural meshes and packs interleaved vertex buffers", () => {
    const cube = createCubeMesh(2);
    expect(cube.vertexCount).toBe(24);
    expect(cube.indexCount).toBe(36);
    expect(cube.bounds.min.equals([-1, -1, -1])).toBe(true);
    expect(cube.bounds.max.equals([1, 1, 1])).toBe(true);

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
});

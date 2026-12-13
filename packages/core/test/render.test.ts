import { describe, expect, it } from "bun:test";
import { createGame } from "../src/app/index.ts";
import { AssetFeature, Assets, AssetServer } from "../src/assets/index.ts";
import { Color, Mat4, Quat, Vec3 } from "../src/math/index.ts";
import {
  Camera2D,
  Camera3D,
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
import { ChildOf, GlobalTransform, Transform, TransformFeature } from "../src/transform/index.ts";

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

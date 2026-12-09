import { describe, expect, it } from "bun:test";
import { createGame, system, Update } from "../src/app/index.ts";
import { AssetFeature, AssetServer } from "../src/assets/index.ts";
import { Diagnostics, DiagnosticsFeature, Gizmos } from "../src/diagnostics/index.ts";
import { Color } from "../src/math/index.ts";
import {
  camera3D,
  createCubeMesh,
  HeadlessRenderBackend,
  Mesh,
  Mesh3D,
  RenderBackendResource,
  RenderFeature
} from "../src/render/index.ts";
import { Transform, TransformFeature } from "../src/transform/index.ts";

describe("partsandpatterns/diagnostics", () => {
  it("records Diagnostics stats and feeds Gizmos vertices into RenderFeature", () => {
    const backend = new HeadlessRenderBackend();
    const game = createGame({ mode: "test", fixedDt: 1 / 60 })
      .insertResource(RenderBackendResource, backend)
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature)
      .use(DiagnosticsFeature)
      .addSystem(Update, system({ gizmos: Gizmos }, ({ gizmos }) => {
        gizmos.axes([0, 0, 0], 2);
        gizmos.box([0, 0, 0], [0.5, 0.5, 0.5], Color.hex(0x22c55e));
      }))
      .start();

    const assets = game.world.requireResource(AssetServer);
    const cube = assets.add(Mesh, createCubeMesh(1));
    game.world.spawn(...camera3D({ transform: Transform.fromXYZ(0, 2, 5).lookingAt(0, 0, 0) }));
    game.world.spawn(Mesh3D({ mesh: cube }), Transform.fromXYZ(0, 0, 0));

    game.frame(1 / 60);

    const diag = game.world.requireResource(Diagnostics);
    expect(diag.fps).toBeCloseTo(60, 0);
    expect(diag.fixedTicksPerFrame).toBe(1);
    expect(diag.entityCount).toBe(2);
    // 1 cube + 1 gizmo batch = 2 draw calls
    expect(diag.drawCalls).toBe(2);
    // axes (3 segments) + box (12 segments) = 15 segments -> 30 vertices -> 210 floats
    expect(backend.lastPacket!.gizmoVertices.length).toBe(15 * 14);
  });
});

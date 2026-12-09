import { describe, expect, it } from "bun:test";
import { createGame, system, Update } from "../src/app/index.ts";
import { Component, mut, query } from "../src/ecs/index.ts";
import { Quat, Vec3 } from "../src/math/index.ts";
import { ChildOf, GlobalTransform, Transform, TransformFeature, TransformStats } from "../src/transform/index.ts";

describe("partsandpatterns/transform", () => {
  it("propagates parent-child hierarchies into GlobalTransform and skips static subtrees", () => {
    const Mover = Component.Tag("Mover");

    const game = createGame({ mode: "test" })
      .use(TransformFeature)
      .addSystem(Update, system(
        { movers: query({ t: mut(Transform) }).where(Mover) },
        ({ movers }) => {
          for(const [, { t }] of movers) {
            Transform.translate(t, 1, 0, 0);
          }
        }
      ))
      .start();

    // Dynamic hierarchy: parent -> child
    const parent = game.world.spawn(Mover, Transform.fromXYZ(10, 0, 0));
    const child = game.world.spawn(ChildOf(parent), Transform.fromXYZ(0, 5, 0));

    // Static entity
    const staticEnt = game.world.spawn(Transform.fromXYZ(100, 200, 300));

    // Frame 1: all 3 entities are newly spawned -> all 3 propagate
    game.frame(0.016);
    const stats = game.world.requireResource(TransformStats);
    expect(stats.lastUpdatedCount).toBe(3);

    const parentWorld = game.world.get(parent, GlobalTransform)!.matrix.toMat4();
    const childWorld = game.world.get(child, GlobalTransform)!.matrix.toMat4();
    const staticWorld = game.world.get(staticEnt, GlobalTransform)!.matrix.toMat4();

    // Parent moved by +1 in Update -> (11, 0, 0); child is at (11, 5, 0)
    expect(parentWorld.transformPoint([0, 0, 0]).equals([11, 0, 0], 1e-4)).toBe(true);
    expect(childWorld.transformPoint([0, 0, 0]).equals([11, 5, 0], 1e-4)).toBe(true);
    expect(staticWorld.transformPoint([0, 0, 0]).equals([100, 200, 300], 1e-4)).toBe(true);

    // Frame 2: only Mover parent changed -> propagates parent + child (2), skips staticEnt!
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(2);

    const childWorld2 = game.world.get(child, GlobalTransform)!.matrix.toMat4();
    expect(childWorld2.transformPoint([0, 0, 0]).equals([12, 5, 0], 1e-4)).toBe(true);
  });

  it("supports Transform.fromXYZ().lookingAt() and rotation composition in hierarchy", () => {
    const game = createGame({ mode: "test" }).use(TransformFeature).start();

    const parent = game.world.spawn(
      Transform({
        position: [0, 0, 0],
        rotation: Quat.fromAxisAngle([0, 1, 0], Math.PI * 0.5)
      })
    );
    const child = game.world.spawn(ChildOf(parent), Transform.fromXYZ(0, 0, -2));

    const cam = game.world.spawn(Transform.fromXYZ(0, 3, 6).lookingAt(0, 0, 0));

    game.frame(0.016);

    const childWorld = game.world.get(child, GlobalTransform)!.matrix.toMat4();
    // Rotating (0, 0, -2) by +90 deg around Y gives (-2, 0, 0)
    expect(childWorld.transformPoint([0, 0, 0]).equals([-2, 0, 0], 1e-4)).toBe(true);

    // Camera at (0, 3, 6) looking at (0, 0, 0) has forward (-Z) aligned with (0, -3, -6) normalized
    const camWorld = game.world.get(cam, GlobalTransform)!.matrix.toMat4();
    const forward = camWorld.transformVector([0, 0, -1]).normalize();
    const expected = new Vec3(0, -3, -6).normalize();
    expect(forward.equals(expected, 1e-4)).toBe(true);
  });
});

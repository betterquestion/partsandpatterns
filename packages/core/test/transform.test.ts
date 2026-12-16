import { describe, expect, it } from "bun:test";
import { createGame, system, Update } from "../src/app/index.ts";
import { Commands, Component, mut, query } from "../src/ecs/index.ts";
import { Quat, Vec3 } from "../src/math/index.ts";
import { ChildOf, GlobalTransform, Transform, TransformFeature, TransformStats } from "../src/transform/index.ts";

describe("partsandpatterns/transform", () => {
  it("propagates bulk writes on successive frames and resolves chunk entities in a system", () => {
    const game = createGame({ mode: "test" })
      .use(TransformFeature)
      .addSystem(Update, system({ movers: query({ t: mut(Transform) }) }, ({ movers }) => {
        for(const chunk of movers.chunks()) {
          const positions = chunk.columns.t!.position as Float32Array;
          for(let i = 0; i < chunk.count; i++) {
            positions[i * 3] = positions[i * 3]! + 1;
            expect(movers.get(chunk.entities[i]!)!.t.position.x).toBe(positions[i * 3]!);
          }
        }
      }))
      .start();
    const a = game.world.spawn(Transform());
    const b = game.world.spawn(Transform.fromXYZ(10, 0, 0));
    game.frame(0.016);
    game.frame(0.016);
    expect(game.world.get(a, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).x).toBe(2);
    expect(game.world.get(b, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).x).toBe(12);
  });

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

  it("propagates GlobalTransform on ChildOf attach, reparent, and detach without local Transform mutation", () => {
    let triggerCommandsReparent = false;
    let parentA!: ReturnType<typeof game.world.spawn>;
    let child!: ReturnType<typeof game.world.spawn>;

    const game = createGame({ mode: "test" })
      .use(TransformFeature)
      .addSystem(Update, system({ commands: Commands }, ({ commands }) => {
        if(triggerCommandsReparent) {
          triggerCommandsReparent = false;
          commands.add(child, ChildOf(parentA));
        }
      }))
      .start();
    const stats = game.world.requireResource(TransformStats);

    parentA = game.world.spawn(Transform.fromXYZ(10, 0, 0));
    const parentB = game.world.spawn(Transform.fromXYZ(0, 20, 0));
    child = game.world.spawn(Transform.fromXYZ(1, 2, 3));
    const grandChild = game.world.spawn(ChildOf(child), Transform.fromXYZ(0, 0, 4));

    // Frame 1: initial spawn propagation
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(4);
    expect(game.world.get(child, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([1, 2, 3], 1e-4)).toBe(true);
    expect(game.world.get(grandChild, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([1, 2, 7], 1e-4)).toBe(true);

    // Frame 2: idle -> nothing propagates
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(0);

    // Attach child to parentA without touching child's local Transform
    game.world.addRelation(child, ChildOf, parentA);
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(2); // child + grandChild
    expect(game.world.get(child, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([11, 2, 3], 1e-4)).toBe(true);
    expect(game.world.get(grandChild, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([11, 2, 7], 1e-4)).toBe(true);

    // Reparent directly via world.add(child, ChildOf(parentB)) without manual removeRelation
    game.world.add(child, ChildOf(parentB));
    expect(game.world.targets(child, ChildOf)).toEqual([parentB]);
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(2);
    expect(game.world.get(child, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([1, 22, 3], 1e-4)).toBe(true);
    expect(game.world.get(grandChild, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([1, 22, 7], 1e-4)).toBe(true);

    // Unparent child back to root without touching child's local Transform
    game.world.removeRelation(child, ChildOf, parentB);
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(2);
    expect(game.world.get(child, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([1, 2, 3], 1e-4)).toBe(true);
    expect(game.world.get(grandChild, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([1, 2, 7], 1e-4)).toBe(true);

    // Deferred Commands reparenting also propagates
    triggerCommandsReparent = true;
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(2);
    expect(game.world.get(child, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([11, 2, 3], 1e-4)).toBe(true);
    expect(game.world.get(grandChild, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([11, 2, 7], 1e-4)).toBe(true);
  });

  it("propagates through transform-less intermediate ancestors on move and reparent", () => {
    const game = createGame({ mode: "test" }).use(TransformFeature).start();
    const stats = game.world.requireResource(TransformStats);

    const rootA = game.world.spawn(Transform.fromXYZ(10, 0, 0));
    const rootB = game.world.spawn(Transform.fromXYZ(-5, 30, 0));
    // Two consecutive logical grouping entities without Transform
    const group1 = game.world.spawn(ChildOf(rootA));
    const group2 = game.world.spawn(ChildOf(group1));
    const leaf = game.world.spawn(ChildOf(group2), Transform.fromXYZ(1, 2, 3));

    // Frame 1: initial propagation through group1 and group2
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(3); // rootA, rootB, leaf
    expect(game.world.get(leaf, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([11, 2, 3], 1e-4)).toBe(true);

    // Move rootA -> propagates through transform-less group1 and group2 to leaf
    game.world.advanceTick();
    game.world.get(rootA, Transform)!.position.set(20, 5, 0);
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(2); // rootA + leaf
    expect(game.world.get(leaf, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([21, 7, 3], 1e-4)).toBe(true);

    // Move only leaf -> must walk up past group2 and group1 to find rootA's GlobalTransform
    game.world.advanceTick();
    game.world.get(leaf, Transform)!.position.set(2, 3, 4);
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(1); // leaf only
    expect(game.world.get(leaf, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([22, 8, 4], 1e-4)).toBe(true);

    // Reparent transform-less group1 from rootA to rootB -> leaf inherits rootB
    game.world.removeRelation(group1, ChildOf, rootA);
    game.world.addRelation(group1, ChildOf, rootB);
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(1); // leaf only
    expect(game.world.get(leaf, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([-3, 33, 4], 1e-4)).toBe(true);

    // Unparent transform-less group1 -> leaf falls back to local transform
    game.world.removeRelation(group1, ChildOf, rootB);
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(1);
    expect(game.world.get(leaf, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([2, 3, 4], 1e-4)).toBe(true);

    // Subsequent idle frame does no work
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(0);

    // Removing Transform from an intermediate ancestor dirties its subtree to inherit the remaining ancestor
    game.world.advanceTick();
    const anc = game.world.spawn(Transform.fromXYZ(10, 0, 0));
    const mid = game.world.spawn(ChildOf(anc), Transform.fromXYZ(2, 0, 0));
    const subLeaf = game.world.spawn(ChildOf(mid), Transform.fromXYZ(1, 0, 0));
    game.frame(0.016);
    expect(game.world.get(subLeaf, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([13, 0, 0], 1e-4)).toBe(true);

    game.world.remove(mid, Transform);
    game.frame(0.016);
    expect(stats.lastUpdatedCount).toBe(1); // subLeaf updated
    expect(game.world.get(subLeaf, GlobalTransform)!.matrix.toMat4().transformPoint([0, 0, 0]).equals([11, 0, 0], 1e-4)).toBe(true);
  });

  it("aims mutable views like the spawn builder and propagates the rotation", () => {
    let aim = false;
    const game = createGame({ mode: "test" })
      .use(TransformFeature)
      .addSystem(Update, system({ cameras: query({ tf: mut(Transform) }) }, ({ cameras }) => {
        if(!aim) return;
        for(const [, { tf }] of cameras) tf.lookAt([0, 0, 0]);
      }))
      .start();
    const { world } = game;
    const camera = world.spawn(Transform.fromXYZ(1, 2, 3));
    game.frame(0.016);
    aim = true;
    game.frame(0.016);
    const forward = world.get(camera, GlobalTransform)!.matrix.toMat4().transformVector([0, 0, -1]);
    expect(forward.equals(new Vec3(-1, -2, -3).normalize(), 1e-5)).toBe(true);

    const target = new Vec3(4, 0, 2);
    const up = new Vec3(0, 0, 1);
    const reference = world.spawn(Transform.fromXYZ(1, 2, 3).lookingAt(4, 0, 2, up));
    world.get(camera, Transform)!.lookAt(target, up);
    const actual = world.get(camera, Transform)!.rotation.toQuat();
    const expected = world.get(reference, Transform)!.rotation.toQuat();
    expect(actual).toEqual(expected);
    const readOnly = world.query(query({ tf: Transform })).get(camera)!;
    // @ts-expect-error Read-only queries cannot rotate a transform.
    expect(readOnly.tf.lookAt).toBeUndefined();
  });
});

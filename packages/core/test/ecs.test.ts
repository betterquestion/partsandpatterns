import { describe, expect, it } from "bun:test";
import {
  and,
  bool,
  changed,
  color,
  Commands,
  Component,
  entityGeneration,
  entityIndex,
  f32,
  managed,
  mut,
  not,
  optional,
  or,
  quat,
  query,
  vec3,
  World
} from "../src/ecs/index.ts";
import { Color, Quat } from "../src/math/index.ts";

describe("partsandpatterns/ecs", () => {
  it("supports generational entity IDs with free-list recycling and stale-handle rejection", () => {
    const world = new World();
    const e1 = world.spawn();
    expect(world.alive(e1)).toBe(true);
    expect(entityGeneration(e1)).toBe(1);

    const idx1 = entityIndex(e1);
    expect(world.despawn(e1)).toBe(true);
    expect(world.alive(e1)).toBe(false);
    expect(world.despawn(e1)).toBe(false);

    const e2 = world.spawn();
    expect(entityIndex(e2)).toBe(idx1);
    expect(entityGeneration(e2)).toBe(2);
    expect(world.alive(e2)).toBe(true);
    expect(world.alive(e1)).toBe(false);
  });

  it("stores SoA components with composite views and change detection", () => {
    const Position = Component.Struct("Position", {
      pos: vec3(0, 0, 0),
      rot: quat(),
      tint: color(1, 1, 1, 1),
      active: bool(true),
      label: managed(() => "unnamed")
    });
    const Velocity = Component.Struct("Velocity", {
      x: f32(0),
      y: f32(0)
    });

    const world = new World();
    const e = world.spawn(
      Position({ pos: [1, 2, 3], tint: Color.linear(0.5, 0.25, 0.75, 1), label: "hero" }),
      Velocity({ x: 10, y: -5 })
    );

    const p = world.get(e, Position)!;
    expect(p.pos.x).toBe(1);
    expect(p.pos.y).toBe(2);
    expect(p.pos.z).toBe(3);
    expect(p.tint.r).toBeCloseTo(0.5);
    expect(p.active).toBe(true);
    expect(p.label).toBe("hero");

    const changedPos = world.query(query({ p: Position }).where(changed(Position)));
    expect(changedPos.count()).toBe(1);

    changedPos._setLastRunTick(world.changeTick);
    expect(changedPos.count()).toBe(0);

    world.advanceTick();
    // Mutating through a mutable query view marks changedTick
    const movers = world.query(query({ p: mut(Position), v: Velocity }));
    for(const [, { p: posView, v }] of movers) {
      posView.pos.x += v.x;
      posView.rot.multiply(Quat.fromAxisAngle([0, 1, 0], Math.PI * 0.5));
    }

    expect(changedPos.count()).toBe(1);
    expect(world.get(e, Position)!.pos.x).toBe(11);

    // Chunks mode exposes raw SoA TypedArrays
    let chunkTotal = 0;
    for(const chunk of movers.chunks()) {
      chunkTotal += chunk.count;
      const posBuf = chunk.columns.p!.pos as Float32Array;
      expect(posBuf[0]).toBe(11);
    }
    expect(chunkTotal).toBe(1);

    // Read-only query views reject accidental mutation
    const readOnlyQuery = world.query(query({ p: Position, v: Velocity }));
    for(const [, { p: roPos, v: roVel }] of readOnlyQuery) {
      // @ts-expect-error read-only Vec3View disallows property mutation at compile time too
      expect(() => { roPos.pos.x = 999; }).toThrow(/read-only/);
      // @ts-expect-error read-only component view disallows field mutation at compile time too
      expect(() => { roVel.x = 999; }).toThrow(/read-only/);
    }
  });

  it("resolves required components recursively with override semantics and cycle detection", () => {
    const Base = Component.Struct("Base", { value: f32(42) });
    const Mid = Component.Tag("Mid", { requires: [() => Base()] });
    const Top = Component.Tag("Top", { requires: [() => Mid()] });

    const world = new World();
    const e1 = world.spawn(Top);
    expect(world.has(e1, Mid)).toBe(true);
    expect(world.has(e1, Base)).toBe(true);
    expect(world.get(e1, Base)!.value).toBe(42);

    // Explicit value overrides `requires` default
    const e2 = world.spawn(Top, Base({ value: 99 }));
    expect(world.get(e2, Base)!.value).toBe(99);

    // Cycle detection
    const CycA: ReturnType<typeof Component.Tag> = Component.Tag("CycA", {
      requires: [() => CycB()]
    });
    const CycB: ReturnType<typeof Component.Tag> = Component.Tag("CycB", {
      requires: [() => CycA()]
    });
    expect(() => world.spawn(CycA)).toThrow(/Circular component requirement/);
  });

  it("supports relations with incoming-edge indexing, cycle detection, and cascade/remove despawn", () => {
    const ChildOf = Component.Relation("ChildOf", { onTargetDespawn: "cascade" });
    const Targets = Component.Relation("Targets", { onTargetDespawn: "remove" });

    const world = new World();
    const root = world.spawn();
    const child = world.spawn(ChildOf(root));
    const grandChild = world.spawn(ChildOf(child));
    const enemy = world.spawn(Targets(root));

    expect(world.sources(root, ChildOf)).toEqual([child]);
    expect(world.targets(child, ChildOf)).toEqual([root]);
    expect(world.hasRelation(enemy, Targets, root)).toBe(true);

    // Cycle detection
    expect(() => world.addRelation(root, ChildOf, grandChild)).toThrow(/Cycle detected/);

    // Despawning root cascades to child and grandChild, but only removes Targets from enemy
    world.despawn(root);
    expect(world.alive(root)).toBe(false);
    expect(world.alive(child)).toBe(false);
    expect(world.alive(grandChild)).toBe(false);
    expect(world.alive(enemy)).toBe(true);
    expect(world.hasRelation(enemy, Targets)).toBe(false);
  });

  it("supports query combinators, optional terms, pairs, and deferred Commands", () => {
    const A = Component.Struct("A", { v: f32(0) });
    const B = Component.Tag("B");
    const C = Component.Tag("C");

    const world = new World();
    const commands = new Commands(world);

    const e1 = commands.spawn(A({ v: 1 }), B);
    const e2 = commands.spawn(A({ v: 2 }), C);
    const e3 = commands.spawn(A({ v: 3 }), B, C);

    // Not yet flushed into component archetypes
    expect(world.has(e1, A)).toBe(false);
    commands.flush();
    expect(world.has(e1, A)).toBe(true);

    const qOr = world.query(query({ a: A, b: optional(B) }).where(or(B, C)));
    expect(qOr.count()).toBe(3);

    const qNotC = world.query(query({ a: A }).where(and(B, not(C))));
    expect(qNotC.single()[0]).toBe(e1);

    const qAllA = world.query(query({ a: A }));
    const pairSums: number[] = [];
    for(const [[, r1], [, r2]] of qAllA.pairs()) {
      pairSums.push(r1.a.v + r2.a.v);
    }
    expect(pairSums.sort((x, y) => x - y)).toEqual([3, 4, 5]);

    expect(world.alive(e2)).toBe(true);
    expect(world.alive(e3)).toBe(true);
  });

  it("supports nested component bundles/arrays in world.spawn, world.add, commands.spawn, and commands.add", () => {
    const world = new World();
    const commands = new Commands(world);

    const Pos = Component.Struct("BundlePos", { x: f32(0) });
    const Vel = Component.Struct("BundleVel", { vx: f32(0) });
    const Tag = Component.Tag("BundleTag");

    function bundle(x: number, vx: number) {
      return [Pos({ x }), [Vel({ vx }), Tag]] as const;
    }

    const e1 = world.spawn(bundle(10, 2));
    expect(world.get(e1, Pos)?.x).toBe(10);
    expect(world.get(e1, Vel)?.vx).toBe(2);
    expect(world.has(e1, Tag)).toBe(true);

    const e2 = commands.spawn(bundle(20, 4));
    commands.flush();
    expect(world.get(e2, Pos)?.x).toBe(20);
    expect(world.get(e2, Vel)?.vx).toBe(4);
    expect(world.has(e2, Tag)).toBe(true);

    const e3 = world.spawn();
    commands.add(e3, bundle(30, 6));
    commands.flush();
    expect(world.get(e3, Pos)?.x).toBe(30);
    expect(world.get(e3, Vel)?.vx).toBe(6);
  });
});

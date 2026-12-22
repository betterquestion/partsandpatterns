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
  entityRef,
  f32,
  handle,
  i32,
  managed,
  mat4,
  mut,
  not,
  optional,
  or,
  quat,
  query,
  u32,
  vec2,
  vec3,
  vec4,
  World,
  type ReadonlyFloat32Array,
  type ReadonlyFloat64Array,
  type ReadonlyInt32Array,
  type ReadonlyUint32Array,
  type ConditionRow,
  type ReadonlyUint8Array
} from "../src/ecs/index.ts";
import { createGame, system, Update } from "../src/app/index.ts";
import { Color, Mat4, Quat } from "../src/math/index.ts";
import { enableComponentRevisionTracking } from "../src/ecs/component.ts";
import { InheritedVisibility, Visibility } from "../src/render/components.ts";
import { ChildOf as TransformChildOf } from "../src/transform/index.ts";

describe("partsandpatterns/ecs", () => {
  it("marks only yielded mutable chunk columns changed", () => {
    const world = new World();
    const Value = Component.Struct("ChunkValue", { n: f32(0) });
    const Other = Component.Struct("Other", { n: f32(0) });
    const a = world.spawn(Value());
    const b = world.spawn(Value(), Other());
    const values = world.query(query({ v: Value }).where(changed(Value)));
    const others = world.query(query({ o: Other }).where(changed(Other)));
    values._setLastRunTick(world.changeTick);
    others._setLastRunTick(world.changeTick);
    world.advanceTick();
    const chunks = world.query(query({ v: mut(Value), o: optional(Other) })).chunks();
    const first = chunks.next().value!;
    expect(values.count()).toBe(1);
    expect(values.get(first.entities[0]!)).toBeDefined();
    chunks.next();
    expect(values.get(a)).toBeDefined();
    expect(values.get(b)).toBeDefined();
    expect(others.count()).toBe(0);
  });

  it("looks up filtered entities without rebinding active iterators and tracks migrated writes", () => {
    const world = new World();
    const Value = Component.Struct("LookupValue", { n: f32(0) });
    const Skip = Component.Tag("Skip");
    const Flag = Component.Tag("Flag");
    const a = world.spawn(Value({ n: 1 }));
    const b = world.spawn(Value({ n: 2 }), Flag);
    const skipped = world.spawn(Value(), Skip);
    const values = world.query(query({ value: mut(Value), flag: optional(Flag) }).where(not(Skip)));
    const changedValues = world.query(query({ value: Value }).where(changed(Value)));
    changedValues._setLastRunTick(world.changeTick);
    world.advanceTick();
    expect(values.get(skipped)).toBeUndefined();
    expect(values.get(world.spawn(Flag))).toBeUndefined();
    for(const row of values) {
      if(row.$entity !== a) continue;
      const other = values.get(b)!;
      expect(other.flag).toBe(true);
      other.value.n = 8;
      expect(row.value.n).toBe(1);
      expect(row.flag).toBeUndefined();
    }
    expect(changedValues.get(a)).toBeUndefined();
    expect(changedValues.get(b)?.value.n).toBe(8);
    const live = world.get(a, Value)!;
    world.add(a, Flag);
    live.n = 9;
    expect(changedValues.get(a)?.value.n).toBe(9);
    expect(values.get(a)?.flag).toBe(true);
    world.despawn(a);
    world.spawn(Value());
    expect(values.get(a)).toBeUndefined();
    expect(() => live.n).toThrow();
  });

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
    for(const { p: posView, v } of movers) {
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
    for(const { p: roPos, v: roVel } of readOnlyQuery) {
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
    expect(qNotC.single().$entity).toBe(e1);

    const qAllA = world.query(query({ a: A }));
    const pairSums: number[] = [];
    for(const [r1, r2] of qAllA.pairs()) {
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

  it("evaluates not(changed(C)) and mixed/nested row filters accurately across archetypes", () => {
    const A = Component.Struct("FilterA", { v: f32(0) });
    const B = Component.Tag("FilterB");
    const C = Component.Struct("FilterC", { v: f32(0) });
    const D = Component.Tag("FilterD");

    const world = new World();
    const eChangedWithB = world.spawn(A({ v: 1 }), B, C({ v: 10 }));
    const eUnchangedWithB = world.spawn(A({ v: 2 }), B, C({ v: 20 }));
    const eChangedNoB = world.spawn(A({ v: 3 }), C({ v: 30 }));
    const eUnchangedNoB = world.spawn(A({ v: 4 }), C({ v: 40 }));
    const eNoCWithD = world.spawn(A({ v: 5 }), D);
    const eNoCWithB = world.spawn(A({ v: 6 }), B);

    const qNotChangedC = world.query(query({ a: A }).where(not(changed(C))));
    const qDoubleNotChangedC = world.query(query({ a: A }).where(not(not(changed(C)))));
    const qNotAndBChangedC = world.query(query({ a: A }).where(not(and(B, changed(C)))));
    const qNotOrBChangedC = world.query(query({ a: A }).where(not(or(B, changed(C)))));
    const qMixed = world.query(query({ a: A }).where(and(not(B), or(changed(C), D))));

    const baseTick = world.changeTick;
    qNotChangedC._setLastRunTick(baseTick);
    qDoubleNotChangedC._setLastRunTick(baseTick);
    qNotAndBChangedC._setLastRunTick(baseTick);
    qNotOrBChangedC._setLastRunTick(baseTick);
    qMixed._setLastRunTick(baseTick);

    world.advanceTick();
    world.get(eChangedWithB, C)!.v = 11;
    world.get(eChangedNoB, C)!.v = 31;

    // not(changed(C)): includes unchanged rows with C AND rows without C
    expect(qNotChangedC.entities().sort()).toEqual(
      [eUnchangedWithB, eUnchangedNoB, eNoCWithD, eNoCWithB].sort()
    );

    // not(not(changed(C))): equivalent to changed(C)
    expect(qDoubleNotChangedC.entities().sort()).toEqual(
      [eChangedWithB, eChangedNoB].sort()
    );

    // not(and(B, changed(C))): excludes only entities that have B AND changed C
    expect(qNotAndBChangedC.entities().sort()).toEqual(
      [eUnchangedWithB, eChangedNoB, eUnchangedNoB, eNoCWithD, eNoCWithB].sort()
    );

    // not(or(B, changed(C))): excludes all entities with B and all entities with changed C
    expect(qNotOrBChangedC.entities().sort()).toEqual(
      [eUnchangedNoB, eNoCWithD].sort()
    );

    // and(not(B), or(changed(C), D)): entities without B that either changed C or have D
    expect(qMixed.entities().sort()).toEqual(
      [eChangedNoB, eNoCWithD].sort()
    );
  });

  it("rejects Query.chunks() when row-level filters are active", () => {
    const Pos = Component.Struct("ChunkPos", { x: f32(0) });
    const Tag = Component.Tag("ChunkTag");
    const world = new World();
    world.spawn(Pos({ x: 1 }), Tag);

    const structuralQuery = world.query(query({ p: Pos }).where(Tag));
    expect([...structuralQuery.chunks()].length).toBe(1);

    const changedQuery = world.query(query({ p: Pos }).where(changed(Pos)));
    expect(() => changedQuery.chunks()).toThrow(/row-level filters/);

    const negatedChangedQuery = world.query(query({ p: Pos }).where(not(changed(Pos))));
    expect(() => negatedChangedQuery.chunks()).toThrow(/row-level filters/);

    const mixedChangedQuery = world.query(query({ p: Pos }).where(or(Tag, changed(Pos))));
    expect(() => mixedChangedQuery.chunks()).toThrow(/row-level filters/);
  });

  it("prevents Mat4View mutability and change-detection leaks", () => {
    const MatComp = Component.Struct("MatComp", { m: mat4() });
    const world = new World();
    const e = world.spawn(MatComp());

    const changedQ = world.query(query({ c: MatComp }).where(changed(MatComp)));
    changedQ._setLastRunTick(world.changeTick);
    world.advanceTick();

    // Read-only query view: data is a detached copy, no rawBuffer/rawOffset, write methods throw
    const roQuery = world.query(query({ c: MatComp }));
    for(const { c } of roQuery) {
      const snapshot = c.m.data;
      snapshot[0] = 999;
      expect(c.m.at(0)).toBe(1);
      expect("rawBuffer" in c.m).toBe(false);
      expect("rawOffset" in c.m).toBe(false);
      expect(() => (c.m as unknown as { setIdentity(): void }).setIdentity()).toThrow(/read-only/);
      expect(() => (c.m as unknown as { set(i: number, v: number): void }).set(0, 5)).toThrow(/read-only/);
      expect(() => (c.m as unknown as { copy(m: Mat4): void }).copy(Mat4.identity())).toThrow(/read-only/);
    }
    expect(changedQ.count()).toBe(0);

    // Mutable query view: mutating detached .data copy does NOT mutate ECS or bypass change detection
    const mutQuery = world.query(query({ c: mut(MatComp) }));
    for(const { c } of mutQuery) {
      const copy = c.m.data;
      copy[12] = 42;
      expect(c.m.at(12)).toBe(0);
      // Fractional, NaN, and out-of-range indices throw without triggering change detection
      expect(() => c.m.at(1.5)).toThrow(RangeError);
      expect(() => c.m.at(Number.NaN)).toThrow(RangeError);
      expect(() => c.m.at(-1)).toThrow(RangeError);
      expect(() => c.m.at(16)).toThrow(RangeError);
      expect(() => c.m.set(1.5, 3)).toThrow(RangeError);
      expect(() => c.m.set(Number.NaN, 3)).toThrow(RangeError);
      expect(() => c.m.set(-1, 3)).toThrow(RangeError);
      expect(() => c.m.set(16, 3)).toThrow(RangeError);
    }
    expect(changedQ.count()).toBe(0);

    // Mutating through Mat4View write methods updates ECS storage and marks changed
    for(const { c } of mutQuery) {
      c.m.set(12, 7);
      expect(c.m.at(12)).toBe(7);
      expect(c.m.data[12]).toBe(7);
    }
    expect(changedQ.count()).toBe(1);

    changedQ._setLastRunTick(world.changeTick);
    world.advanceTick();

    const custom = new Float32Array(16);
    custom[0] = 2;
    custom[5] = 3;
    custom[10] = 4;
    custom[15] = 1;
    world.get(e, MatComp)!.m.setData(custom);
    expect(world.get(e, MatComp)!.m.at(5)).toBe(3);
    expect(changedQ.count()).toBe(1);
  });

  it("keeps Commands.spawn() entities invisible until flush() and handles reservation failure paths", () => {
    const Comp = Component.Struct("DeferredComp", { v: f32(0) });
    const Other = Component.Tag("DeferredOther");
    const CycA: ReturnType<typeof Component.Tag> = Component.Tag("DeferredCycA", {
      requires: [() => CycB()]
    });
    const CycB: ReturnType<typeof Component.Tag> = Component.Tag("DeferredCycB", {
      requires: [() => CycA()]
    });
    const Rel = Component.Relation("DeferredRel", { onTargetDespawn: "cascade" });

    const world = new World();
    const commands = new Commands(world);

    const allQuery = world.query(query());
    const withoutCompQuery = world.query(query().where(not(Comp)));

    const deferred = commands.spawn(Comp({ v: 10 }));
    const deferredChild = commands.spawn(Comp({ v: 20 }), Rel(deferred));
    commands.add(deferred, Other);

    // Before flush: not alive, not counted, not queryable, cannot be mutated directly
    expect(world.alive(deferred)).toBe(false);
    expect(world.alive(deferredChild)).toBe(false);
    expect(world.entityCount).toBe(0);
    expect(allQuery.count()).toBe(0);
    expect(withoutCompQuery.count()).toBe(0);
    expect(world.has(deferred, Comp)).toBe(false);
    expect(world.get(deferred, Comp)).toBeUndefined();
    expect(() => world.add(deferred, Other)).toThrow(/dead entity/);

    // Direct world.spawn() while entities are reserved does not collide with reserved slots
    const direct = world.spawn();
    expect(entityIndex(direct)).not.toBe(entityIndex(deferred));
    expect(entityIndex(direct)).not.toBe(entityIndex(deferredChild));
    expect(world.entityCount).toBe(1);

    // Flush commits both entities, relations, and follow-up commands
    commands.flush();
    expect(world.alive(deferred)).toBe(true);
    expect(world.alive(deferredChild)).toBe(true);
    expect(world.entityCount).toBe(3);
    expect(world.get(deferred, Comp)?.v).toBe(10);
    expect(world.has(deferred, Other)).toBe(true);
    expect(world.hasRelation(deferredChild, Rel, deferred)).toBe(true);

    // Failure path 1: direct world.spawn() rollback on circular requires
    const countBefore = world.entityCount;
    expect(() => world.spawn(CycA)).toThrow(/Circular component requirement/);
    expect(world.entityCount).toBe(countBefore);

    // Failure path 2: direct world.spawn() rollback on invalid relation target
    const deadTarget = world.spawn();
    world.despawn(deadTarget);
    expect(() => world.spawn(Comp({ v: 99 }), Rel(deadTarget))).toThrow(/dead entity/);
    expect(world.entityCount).toBe(countBefore);
    expect(world.query(query({ c: Comp })).count()).toBe(2);

    // Failure path 3: Commands.flush() throwing releases both failing and subsequent reserved entities
    const badReserved = commands.spawn(CycA);
    const trailingReserved = commands.spawn(Comp({ v: 30 }));
    const badIdx = entityIndex(badReserved);
    const trailingIdx = entityIndex(trailingReserved);
    const badGen = entityGeneration(badReserved);
    const trailingGen = entityGeneration(trailingReserved);

    expect(() => commands.flush()).toThrow(/Circular component requirement/);
    expect(world.alive(badReserved)).toBe(false);
    expect(world.alive(trailingReserved)).toBe(false);
    expect(world.entityCount).toBe(countBefore);

    // Freed slots are recycled with bumped generations and stale handles remain dead
    const recycledA = world.spawn();
    const recycledB = world.spawn();
    const recycledIndices = [entityIndex(recycledA), entityIndex(recycledB)].sort((a, b) => a - b);
    expect(recycledIndices).toEqual([badIdx, trailingIdx].sort((a, b) => a - b));
    if(entityIndex(recycledA) === badIdx) {
      expect(entityGeneration(recycledA)).toBe(badGen + 1);
      expect(entityGeneration(recycledB)).toBe(trailingGen + 1);
    } else {
      expect(entityGeneration(recycledA)).toBe(trailingGen + 1);
      expect(entityGeneration(recycledB)).toBe(badGen + 1);
    }
    expect(world.alive(badReserved)).toBe(false);
    expect(world.alive(trailingReserved)).toBe(false);

    // Calling _commitReservedEntity on an already-committed or dead handle is a safe no-op
    world._commitReservedEntity(deferred, [Comp({ v: 999 })]);
    expect(world.get(deferred, Comp)?.v).toBe(10);
  });

  it("supports nested iteration on the same Query without corrupting outer cursors", () => {
    const Pos = Component.Struct("NestedPos", { pos: vec3(0, 0, 0) });
    const world = new World();
    const e1 = world.spawn(Pos({ pos: [1, 10, 100] }));
    const e2 = world.spawn(Pos({ pos: [2, 20, 200] }));
    const e3 = world.spawn(Pos({ pos: [3, 30, 300] }));

    const q = world.query(query({ p: Pos }));
    const pairs: Array<[number, number, number, number]> = [];

    for(const outerRow of q) {
      for(const innerRow of q) {
        pairs.push([outerRow.$entity, innerRow.$entity, outerRow.p.pos.x, innerRow.p.pos.x]);
      }
      // Verify outer cursor is still intact after inner loop completes
      expect(outerRow.p.pos.y).toBe(outerRow.p.pos.x * 10);
    }

    expect(pairs.length).toBe(9);
    expect(pairs[0]).toEqual([e1, e1, 1, 1]);
    expect(pairs[1]).toEqual([e1, e2, 1, 2]);
    expect(pairs[2]).toEqual([e1, e3, 1, 3]);
    expect(pairs[4]).toEqual([e2, e2, 2, 2]);
    expect(pairs[8]).toEqual([e3, e3, 3, 3]);

    // Early break and exception in inner loop still preserve outer cursor
    const seenOuter: number[] = [];
    for(const outerRow of q) {
      const expectedX = outerRow.p.pos.x;
      for(const innerRow of q) {
        if(innerRow.p.pos.x === 2) break;
      }
      expect(outerRow.p.pos.x).toBe(expectedX);
      expect(q.first()!.p.pos.x).toBe(1);
      expect(outerRow.p.pos.x).toBe(expectedX);
      seenOuter.push(outerRow.$entity);
    }
    expect(seenOuter).toEqual([e1, e2, e3]);
  });

  it("supports configurable acyclic relations and preserves ChildOf cycle prevention", () => {
    const AlliedWith = Component.Relation("AlliedWith");
    const StrictDep = Component.Relation("StrictDep", { acyclic: true, onTargetDespawn: "remove" });
    const CyclicCascade = Component.Relation("CyclicCascade", { acyclic: false, onTargetDespawn: "cascade" });

    expect(TransformChildOf.acyclic).toBe(true);
    expect(AlliedWith.acyclic).toBe(false);
    expect(StrictDep.acyclic).toBe(true);
    expect(CyclicCascade.acyclic).toBe(false);

    const world = new World();
    const a = world.spawn();
    const b = world.spawn();
    const c = world.spawn();

    // Cyclic relations work for non-acyclic relations (including mutual edges and self-loops)
    world.addRelation(a, AlliedWith, b);
    world.addRelation(b, AlliedWith, a);
    world.addRelation(a, AlliedWith, a);
    expect(world.hasRelation(a, AlliedWith, b)).toBe(true);
    expect(world.hasRelation(b, AlliedWith, a)).toBe(true);
    expect(world.hasRelation(a, AlliedWith, a)).toBe(true);

    // Transform ChildOf and explicit acyclic relations still reject cycles and self-loops
    world.addRelation(b, TransformChildOf, a);
    world.addRelation(c, TransformChildOf, b);
    expect(() => world.addRelation(a, TransformChildOf, c)).toThrow(/Cycle detected/);
    expect(() => world.addRelation(a, TransformChildOf, a)).toThrow(/Self-referential/);

    world.addRelation(b, StrictDep, a);
    expect(() => world.addRelation(a, StrictDep, b)).toThrow(/Cycle detected/);
    expect(() => world.addRelation(a, StrictDep, a)).toThrow(/Self-referential/);
  });

  it("leaves no dangling edges after removing relations or despawning targets", () => {
    const AlliedWith = Component.Relation("DanglingAlliedWith", { onTargetDespawn: "remove" });
    const world = new World();
    const a = world.spawn();
    const b = world.spawn();

    world.addRelation(a, AlliedWith, b);
    world.addRelation(b, AlliedWith, a);
    world.addRelation(a, AlliedWith, a);
    world.removeRelation(a, AlliedWith, b);
    world.removeRelation(a, AlliedWith, a);
    world.removeRelation(b, AlliedWith, a);
    for(const entity of [a, b]) {
      expect(world.hasRelation(entity, AlliedWith)).toBe(false);
      expect(world.targets(entity, AlliedWith)).toEqual([]);
      expect(world.sources(entity, AlliedWith)).toEqual([]);
    }

    world.addRelation(a, AlliedWith, b);
    world.despawn(b);
    expect(world.alive(a)).toBe(true);
    expect(world.hasRelation(a, AlliedWith)).toBe(false);
    expect(world.targets(a, AlliedWith)).toEqual([]);
    expect(world.sources(b, AlliedWith)).toEqual([]);
  });

  it("stays consistent through repeated add, remove and despawn churn", () => {
    const AlliedWith = Component.Relation("ChurnAlliedWith", { onTargetDespawn: "remove" });
    const world = new World();
    const hub = world.spawn();

    for(let i = 0; i < 100; i++) {
      // Reuses the previous spoke's index, so it must not inherit its edges
      const spoke = world.spawn();
      expect(world.targets(spoke, AlliedWith)).toEqual([]);
      expect(world.sources(spoke, AlliedWith)).toEqual([]);

      world.addRelation(spoke, AlliedWith, hub);
      world.addRelation(hub, AlliedWith, spoke);
      expect(world.targets(hub, AlliedWith)).toEqual([spoke]);
      expect(world.sources(hub, AlliedWith)).toEqual([spoke]);

      // Alternate between removing the edges first and leaving them to despawn()
      if(i % 2 === 0) {
        world.removeRelation(spoke, AlliedWith, hub);
        world.removeRelation(hub, AlliedWith, spoke);
      }
      world.despawn(spoke);

      expect(world.hasRelation(hub, AlliedWith)).toBe(false);
      expect(world.targets(hub, AlliedWith)).toEqual([]);
      expect(world.sources(hub, AlliedWith)).toEqual([]);
      expect(world.targets(spoke, AlliedWith)).toEqual([]);
      expect(world.sources(spoke, AlliedWith)).toEqual([]);
    }
  });

  it("terminates a cyclic cascade despawn", () => {
    const CyclicCascade = Component.Relation("CyclicDespawnCascade", { acyclic: false, onTargetDespawn: "cascade" });
    const world = new World();
    const x = world.spawn();
    const y = world.spawn();
    world.addRelation(x, CyclicCascade, y);
    world.addRelation(y, CyclicCascade, x);
    world.despawn(x);
    expect(world.alive(x)).toBe(false);
    expect(world.alive(y)).toBe(false);
  });

  it("handles 32-bit changeTick wrap-around boundaries accurately", () => {
    const Val = Component.Struct("WrapVal", { x: f32(0) });
    const world = new World();

    world._setChangeTick(0xFFFFFFFE);
    const eOld = world.spawn(Val({ x: 1 }));
    expect(world.advanceTick()).toBe(0xFFFFFFFF);
    const eAtMax = world.spawn(Val({ x: 2 }));

    // Fresh query created near u32 max sees all existing entities as changed
    const freshQ = world.query(query({ v: Val }).where(changed(Val)));
    expect(freshQ.entities().sort()).toEqual([eOld, eAtMax].sort());

    const changedQ = world.query(query({ v: Val }).where(changed(Val)));
    const unchangedQ = world.query(query({ v: Val }).where(not(changed(Val))));
    changedQ._setLastRunTick(0xFFFFFFFF);
    unchangedQ._setLastRunTick(0xFFFFFFFF);

    expect(changedQ.count()).toBe(0);
    expect(unchangedQ.entities().sort()).toEqual([eOld, eAtMax].sort());

    // Advance across 0xFFFFFFFF -> 0 wrap boundary
    expect(world.advanceTick()).toBe(0);
    world.get(eOld, Val)!.x = 10;

    expect(changedQ.entities()).toEqual([eOld]);
    expect(unchangedQ.entities()).toEqual([eAtMax]);

    // Advance 0 -> 1 after setting lastRunTick to 0
    changedQ._setLastRunTick(0);
    unchangedQ._setLastRunTick(0);
    expect(changedQ.count()).toBe(0);
    expect(unchangedQ.entities().sort()).toEqual([eOld, eAtMax].sort());

    expect(world.advanceTick()).toBe(1);
    world.get(eAtMax, Val)!.x = 20;
    expect(changedQ.entities()).toEqual([eAtMax]);
    expect(unchangedQ.entities()).toEqual([eOld]);

    // Half-space boundary: 0x7FFFFFFF ticks ahead is changed, 0x80000000 is behind
    changedQ._setLastRunTick(0);
    world._setChangeTick(0x7FFFFFFF);
    world.get(eOld, Val)!.x = 30;
    world._setChangeTick(0x80000000);
    world.get(eAtMax, Val)!.x = 40;
    expect(changedQ.entities()).toEqual([eOld]);
  });

  it("infers typed live-sliced Query.chunks() columns, enforces readonly views, and tracks bulk changes", () => {
    const AllFields = Component.Struct("ChunkAllFields", {
      f: f32(1),
      u: u32(2),
      i: i32(-3),
      b: bool(true),
      v2: vec2(1, 2),
      v3: vec3(1, 2, 3),
      v4: vec4(1, 2, 3, 4),
      q: quat(0, 0, 0, 1),
      m: mat4(),
      c: color(0.25, 0.5, 0.75, 1),
      h: handle<{ id: number }>(),
      ref: entityRef(),
      label: managed(() => "init")
    });
    const OptStruct = Component.Struct("ChunkOptStruct", { value: f32(7) });
    const Flag = Component.Tag("ChunkFlag");

    const world = new World();
    const spawned = Array.from({ length: 20 }, (_, idx) => world.spawn(AllFields({ f: idx, u: idx, i: -idx, label: `e${idx}` })));
    // Shrink live count well below grown capacity (32)
    for(let idx = 5; idx < 20; idx++) {
      world.despawn(spawned[idx]!);
    }

    const other = world.spawn(AllFields({ f: 99, label: "other" }), OptStruct({ value: 42 }), Flag);

    const changedAll = world.query(query({ a: AllFields }).where(changed(AllFields)));
    const changedOpt = world.query(query({ o: OptStruct }).where(changed(OptStruct)));
    changedAll._setLastRunTick(world.changeTick);
    changedOpt._setLastRunTick(world.changeTick);
    world.advanceTick();

    // 1. Read-only chunk query: exact Readonly* column types, live-row slicing, no change marks
    const roQuery = world.query(query({
      all: AllFields,
      opt: optional(OptStruct),
      tag: optional(Flag)
    }));

    const roChunks = [...roQuery.chunks()];
    expect(roChunks.length).toBe(2);
    expect(changedAll.count()).toBe(0);
    expect(changedOpt.count()).toBe(0);

    const roFirst = roChunks.find(ch => ch.count === 5)!;
    const roSecond = roChunks.find(ch => ch.count === 1)!;
    expect(roFirst.entities.length).toBe(5);
    expect(roFirst.columns.tag).toBeUndefined();
    expect(roFirst.columns.opt).toBeUndefined();
    expect(roSecond.columns.opt?.value[0]).toBe(42);
    expect(roSecond.columns.tag).toBeUndefined();

    // Exact inferred read-only types and live-row lengths (arch.capacity = 32 > count = 5)
    const roF: ReadonlyFloat32Array = roFirst.columns.all.f;
    const roU: ReadonlyUint32Array = roFirst.columns.all.u;
    const roI: ReadonlyInt32Array = roFirst.columns.all.i;
    const roB: ReadonlyUint8Array = roFirst.columns.all.b;
    const roV2: ReadonlyFloat32Array = roFirst.columns.all.v2;
    const roV3: ReadonlyFloat32Array = roFirst.columns.all.v3;
    const roV4: ReadonlyFloat32Array = roFirst.columns.all.v4;
    const roQ: ReadonlyFloat32Array = roFirst.columns.all.q;
    const roM: ReadonlyFloat32Array = roFirst.columns.all.m;
    const roC: ReadonlyFloat32Array = roFirst.columns.all.c;
    const roH: ReadonlyUint32Array = roFirst.columns.all.h;
    const roRef: ReadonlyFloat64Array = roFirst.columns.all.ref;
    const roLabel: readonly string[] = roFirst.columns.all.label;

    expect(roF.length).toBe(5);
    expect(roU.length).toBe(5);
    expect(roI.length).toBe(5);
    expect(roB.length).toBe(5);
    expect(roV2.length).toBe(10);
    expect(roV3.length).toBe(15);
    expect(roV4.length).toBe(20);
    expect(roQ.length).toBe(20);
    expect(roM.length).toBe(80);
    expect(roC.length).toBe(20);
    expect(roH.length).toBe(5);
    expect(roRef.length).toBe(5);
    // Managed arrays expose backing storage directly (zero-copy; capacity length)
    expect(roLabel.length).toBeGreaterThanOrEqual(5);
    expect(roLabel[0]).toBe("e0");

    // Readable TypedArray metadata, iteration, subarray, and slice (returns mutable copy)
    expect(roF.BYTES_PER_ELEMENT).toBe(4);
    expect(roF.byteLength).toBe(20);
    expect(roF.byteOffset).toBe(0);
    expect(roF.buffer.byteLength).toBeGreaterThan(roF.byteLength);
    expect([...roF]).toEqual([0, 1, 2, 3, 4]);
    const roSub: ReadonlyFloat32Array = roF.subarray(1, 3);
    expect([...roSub]).toEqual([1, 2]);
    const roCopy: Float32Array = roF.slice();
    roCopy[0] = 777;
    expect(roF[0]).toBe(0);

    // Compile-time readonly rejections (typechecked, never executed at runtime)
    function _typeChecks(): void {
      // @ts-expect-error ReadonlyFloat32Array cannot be assigned to mutable Float32Array
      const _badMutF: Float32Array = roF;
      // @ts-expect-error ReadonlyUint32Array cannot be assigned to mutable Uint32Array
      const _badMutU: Uint32Array = roU;
      // @ts-expect-error ReadonlyInt32Array cannot be assigned to mutable Int32Array
      const _badMutI: Int32Array = roI;
      // @ts-expect-error ReadonlyUint8Array cannot be assigned to mutable Uint8Array
      const _badMutB: Uint8Array = roB;
      // @ts-expect-error ReadonlyFloat64Array cannot be assigned to mutable Float64Array
      const _badMutRef: Float64Array = roRef;
      // @ts-expect-error ReadonlyFloat32Array is distinct from ReadonlyUint32Array
      const _badCross: ReadonlyUint32Array = roF;
      // @ts-expect-error subarray on ReadonlyFloat32Array stays readonly
      const _badSub: Float32Array = roF.subarray(0, 2);
      // @ts-expect-error index write rejected on ReadonlyFloat32Array
      roF[0] = 1;
      // @ts-expect-error set rejected on ReadonlyFloat32Array
      roF.set([1]);
      // @ts-expect-error fill rejected on ReadonlyFloat32Array
      roF.fill(0);
      // @ts-expect-error copyWithin rejected on ReadonlyFloat32Array
      roF.copyWithin(0, 1);
      // @ts-expect-error reverse rejected on ReadonlyFloat32Array
      roF.reverse();
      // @ts-expect-error sort rejected on ReadonlyFloat32Array
      roF.sort();
      // @ts-expect-error index write rejected on readonly managed array
      roLabel[0] = "nope";
      // @ts-expect-error push rejected on readonly managed array
      roLabel.push("nope");
      // @ts-expect-error optional chunk column must be narrowed before access
      void roFirst.columns.opt.value;
      void _badMutF;
      void _badMutU;
      void _badMutI;
      void _badMutB;
      void _badMutRef;
      void _badCross;
      void _badSub;
    }
    expect(typeof _typeChecks).toBe("function");

    // Mutable TypedArrays remain assignable to their Readonly* counterparts
    const _acceptF: ReadonlyFloat32Array = new Float32Array(2);
    const _acceptRef: ReadonlyFloat64Array = new Float64Array(2);
    const _acceptU: ReadonlyUint32Array = new Uint32Array(2);
    const _acceptI: ReadonlyInt32Array = new Int32Array(2);
    const _acceptB: ReadonlyUint8Array = new Uint8Array(2);
    expect(_acceptF.length + _acceptRef.length + _acceptU.length + _acceptI.length + _acceptB.length).toBe(10);

    // 2. Mutable chunk query: exact mutable types, zero-copy write visibility, bulk change tracking
    const mutQuery = world.query(query({
      all: mut(AllFields),
      opt: optional(OptStruct),
      tag: Flag
    }));
    const mutIter = mutQuery.chunks();
    const mutChunk = mutIter.next().value!;
    expect(mutChunk.count).toBe(1);
    expect(mutChunk.entities[0]).toBe(other);
    expect(mutChunk.columns.tag).toBeUndefined();

    const mutF: Float32Array = mutChunk.columns.all.f;
    const mutU: Uint32Array = mutChunk.columns.all.u;
    const mutI: Int32Array = mutChunk.columns.all.i;
    const mutB: Uint8Array = mutChunk.columns.all.b;
    const mutV3: Float32Array = mutChunk.columns.all.v3;
    const mutH: Uint32Array = mutChunk.columns.all.h;
    const mutRef: Float64Array = mutChunk.columns.all.ref;
    const mutLabel: string[] = mutChunk.columns.all.label;

    // Writes to mutable chunk columns are immediately visible via world.get() and query iteration
    mutF[0] = 123.5;
    mutU[0] = 77;
    mutI[0] = -42;
    mutB[0] = 0;
    mutV3[0] = 10;
    mutV3[1] = 20;
    mutV3[2] = 30;
    mutH[0] = 9;
    mutRef[0] = other;
    mutLabel[0] = "renamed";

    const got = world.get(other, AllFields)!;
    expect(got.f).toBe(123.5);
    expect(got.u).toBe(77);
    expect(got.i).toBe(-42);
    expect(got.b).toBe(false);
    expect(got.v3.x).toBe(10);
    expect(got.v3.y).toBe(20);
    expect(got.v3.z).toBe(30);
    expect(got.h).toBe(9);
    expect(got.ref).toBe(other);
    expect(got.label).toBe("renamed");
    expect(mutQuery.get(other)!.all.f).toBe(123.5);

    function _mutTypeChecks(): void {
      // @ts-expect-error column container properties are readonly
      mutChunk.columns.all.f = new Float32Array(1);
    }
    expect(typeof _mutTypeChecks).toBe("function");

    // Only mutable column `AllFields` on the yielded chunk is marked changed; read-only `OptStruct` is not
    expect(changedAll.entities()).toEqual([other]);
    expect(changedOpt.count()).toBe(0);
    expect(mutIter.next().done).toBe(true);

    // Yielding only one chunk of a multi-archetype mutable query leaves unyielded chunk unmarked
    world.advanceTick();
    changedAll._setLastRunTick(world.changeTick - 1);
    const allMutIter = world.query(query({ all: mut(AllFields) })).chunks();
    const firstYielded = allMutIter.next().value!;
    expect(firstYielded.count).toBe(5);
    expect(changedAll.count()).toBe(5);
    // And trailing capacity rows beyond `count` remain at the old tick
    const grownArch = [...world._archetypes()].find(a => a.has(AllFields.id) && a.count === 5)!;
    expect(grownArch.capacity).toBeGreaterThan(grownArch.count);
    const ticks = grownArch.changedTicks.get(AllFields.id)!;
    expect(ticks[0]).toBe(world.changeTick);
    expect(ticks[5]).not.toBe(world.changeTick);
    const secondYielded = allMutIter.next().value!;
    expect(secondYielded.count).toBe(1);
    expect(changedAll.count()).toBe(6);
  });

  it("exposes readonly $entity, allows user field named entity, and rejects reserved $entity key", () => {
    const Meta = Component.Struct("EntityFieldMeta", { code: f32(0) });
    const world = new World();
    const e1 = world.spawn(Meta({ code: 7 }));
    const e2 = world.spawn(Meta({ code: 13 }));

    const q = world.query(query({ entity: mut(Meta) }));
    const seen: Array<[number, number]> = [];
    for(const row of q) {
      // @ts-expect-error $entity is readonly on QueryRow
      expect(() => { row.$entity = e2; }).toThrow(TypeError);
      seen.push([row.$entity, row.entity.code]);
      row.entity.code += 1;
    }
    expect(seen).toEqual([[e1, 7], [e2, 13]]);
    expect(q.get(e1)?.$entity).toBe(e1);
    expect(q.get(e1)?.entity.code).toBe(8);
    expect(q.first()?.$entity).toBe(e1);

    const singleQ = world.query(query({ entity: Meta }));
    world.despawn(e2);
    expect(singleQ.single().$entity).toBe(e1);
    expect(singleQ.single().entity.code).toBe(8);

    // @ts-expect-error $entity is reserved in QueryShape
    expect(() => query({ $entity: Meta })).toThrow(/reserved/);
  });

  it("handles optional and composite fields across multiple archetypes with precise change detection and read-only protection", () => {
    const Body = Component.Struct("MultiBody", {
      p2: vec2(1, 2),
      p3: vec3(3, 4, 5),
      p4: vec4(6, 7, 8, 9),
      rot: quat(0, 0, 0, 1),
      tint: color(1, 0.5, 0.25, 1),
      scalar: f32(10)
    });
    const Extra = Component.Struct("MultiExtra", { weight: f32(1) });
    const Flag = Component.Tag("MultiFlag");
    const GroupB = Component.Tag("MultiGroupB");

    const world = new World();
    const e1 = world.spawn(Body({ scalar: 1 }), Extra({ weight: 100 }), Flag);
    const e2 = world.spawn(Body({ scalar: 2 }));
    const e3 = world.spawn(Body({ scalar: 3 }), Extra({ weight: 300 }), GroupB);
    const e4 = world.spawn(Body({ scalar: 4 }), Flag, GroupB);

    const changedBody = world.query(query({ b: Body }).where(changed(Body)));
    const changedExtra = world.query(query({ e: Extra }).where(changed(Extra)));
    changedBody._setLastRunTick(world.changeTick);
    changedExtra._setLastRunTick(world.changeTick);
    world.advanceTick();

    // Read-only iteration across 4 archetypes must not mark changed and must reject composite & scalar writes
    const ro = world.query(query({ b: Body, extra: optional(Extra), flag: optional(Flag) }));
    const snapshot: Array<[number, number, number | undefined, true | undefined]> = [];
    for(const row of ro) {
      snapshot.push([row.$entity, row.b.scalar, row.extra?.weight, row.flag]);
      expect(() => { (row.b.p2 as { x: number }).x = 99; }).toThrow(/read-only/);
      expect(() => { (row.b.p3 as { y: number }).y = 99; }).toThrow(/read-only/);
      expect(() => { (row.b.p4 as { w: number }).w = 99; }).toThrow(/read-only/);
      expect(() => { (row.b.rot as { x: number }).x = 99; }).toThrow(/read-only/);
      expect(() => { (row.b.tint as { r: number }).r = 99; }).toThrow(/read-only/);
      expect(() => { (row.b as { scalar: number }).scalar = 99; }).toThrow(/read-only/);
    }
    expect(snapshot).toEqual([
      [e1, 1, 100, true],
      [e2, 2, undefined, undefined],
      [e3, 3, 300, undefined],
      [e4, 4, undefined, true]
    ]);
    expect(changedBody.count()).toBe(0);
    expect(changedExtra.count()).toBe(0);

    // Mutate only e2 (Body composite fields) and e3 (Extra scalar) — precise per-entity change detection
    const rw = world.query(query({ b: mut(Body), extra: optional(mut(Extra)), flag: optional(Flag) }));
    for(const row of rw) {
      if(row.$entity === e2) {
        row.b.p2.x = 11;
        row.b.p3.z = 55;
        row.b.p4.w = 99;
        row.b.tint.a = 0.5;
      }
      if(row.$entity === e3 && row.extra) {
        row.extra.weight = 350;
      }
    }
    expect(changedBody.entities()).toEqual([e2]);
    expect(changedExtra.entities()).toEqual([e3]);
    expect(world.get(e2, Body)!.p2.x).toBe(11);
    expect(world.get(e2, Body)!.p3.z).toBe(55);
    expect(world.get(e2, Body)!.p4.w).toBe(99);
    expect(world.get(e2, Body)!.tint.a).toBeCloseTo(0.5);
    expect(world.get(e3, Extra)!.weight).toBe(350);
  });

  it("releases borrowed rows on early exit and throw during nested iteration", () => {
    const Val = Component.Struct("EarlyExitVal", { n: f32(0) });
    const world = new World();
    const e1 = world.spawn(Val({ n: 1 }));
    const e2 = world.spawn(Val({ n: 2 }));
    const e3 = world.spawn(Val({ n: 3 }));

    const q = world.query(query({ v: Val }));
    // A loop hands its row object back when it ends, however it ends, so that two
    // levels of nesting never need more than two of them
    const rows = new Set<unknown>();

    // Early break in nested iteration
    const outerSeen: number[] = [];
    for(const outer of q) {
      rows.add(outer);
      const expected = outer.v.n;
      for(const inner of q) {
        rows.add(inner);
        expect(inner).not.toBe(outer);
        if(inner.v.n === 2) break;
      }
      expect(outer.v.n).toBe(expected);
      expect(outer.$entity).toBe(expected === 1 ? e1 : expected === 2 ? e2 : e3);
      outerSeen.push(expected);
    }
    expect(outerSeen).toEqual([1, 2, 3]);
    expect(rows.size).toBe(2);

    // Exception thrown inside inner loop releases both rows
    expect(() => {
      for(const outer of q) {
        rows.add(outer);
        for(const inner of q) {
          rows.add(inner);
          if(outer.v.n === 1 && inner.v.n === 2) throw new Error("abort");
        }
      }
    }).toThrow("abort");

    const visited: number[] = [];
    for(const outer of q) {
      rows.add(outer);
      for(const inner of q) {
        rows.add(inner);
        visited.push(outer.v.n * 10 + inner.v.n);
      }
    }
    expect(visited).toEqual([11, 12, 13, 21, 22, 23, 31, 32, 33]);
    expect(rows.size).toBe(2);

    // Pairs across multiple archetypes returns independent borrowed rows with $entity
    const Tag = Component.Tag("PairTag");
    const e4 = world.spawn(Val({ n: 4 }), Tag);
    const pairIds: Array<[number, number, number]> = [];
    for(const [a, b] of q.pairs()) {
      pairIds.push([a.$entity, b.$entity, a.v.n + b.v.n]);
    }
    expect(pairIds.length).toBe(6);
    expect(pairIds[pairIds.length - 1]).toEqual([e3, e4, 7]);
  });
});

describe("query find() and count() with a condition", () => {
  const Health = Component.Struct("ConditionHealth", { value: f32(100) });
  const Body = Component.Struct("ConditionBody", {
    position: vec3(0, 0, 0),
    active: bool(true),
    label: managed(() => "none")
  });
  const Enemy = Component.Tag("ConditionEnemy");
  const Dead = Component.Tag("ConditionDead");
  const Elite = Component.Tag("ConditionElite");

  it("searches matching entities of every archetype in storage order", () => {
    const world = new World();
    const enemies = world.query(query({ health: Health, elite: optional(Elite), enemy: Enemy }).where(not(Dead)));
    const a = world.spawn(Health({ value: 90 }), Enemy);
    const b = world.spawn(Health({ value: 10 }), Enemy);
    const c = world.spawn(Health({ value: 20 }), Enemy, Elite);
    world.spawn(Health({ value: 5 }), Enemy, Dead);
    world.spawn(Health({ value: 1 }));

    expect(enemies.find(({ health }) => health.value < 25)!.$entity).toBe(b);
    expect(enemies.find(({ elite }) => elite === true)!.$entity).toBe(c);
    expect(enemies.find(({ elite, enemy }) => elite === undefined && enemy)!.$entity).toBe(a);
    expect(enemies.find(row => row.$entity === c)!.health.value).toBe(20);
    expect(enemies.count(({ health }) => health.value < 25)).toBe(2);
    expect(enemies.count(({ elite }) => elite === undefined)).toBe(2);
    expect(enemies.count()).toBe(3);

    // Archetypes added later are searched too
    const Late = Component.Tag("ConditionLate");
    const d = world.spawn(Health({ value: 0 }), Enemy, Late);
    expect(enemies.find(({ health }) => health.value === 0)!.$entity).toBe(d);
    expect(enemies.count(({ health }) => health.value < 25)).toBe(3);
  });

  it("stops find() at the first match and runs count() on every entity", () => {
    const world = new World();
    world.spawn(Health({ value: 1 }));
    world.spawn(Health({ value: 2 }));
    world.spawn(Health({ value: 3 }), Elite);
    world.spawn(Health({ value: 4 }), Elite);
    const source = world.query(query({ health: Health }));
    const log: number[] = [];
    function is(...values: number[]) {
      return ({ health }: { readonly health: { readonly value: number } }) => {
        log.push(health.value);
        return values.includes(health.value);
      };
    }

    expect(source.find(is(2, 3))!.health.value).toBe(2);
    expect(log).toEqual([1, 2]);

    log.length = 0;
    expect(source.find(is(3))!.health.value).toBe(3);
    expect(log).toEqual([1, 2, 3]);

    log.length = 0;
    expect(source.find(is())).toBeUndefined();
    expect(log).toEqual([1, 2, 3, 4]);

    log.length = 0;
    expect(source.count(is(2, 3))).toBe(2);
    expect(log).toEqual([1, 2, 3, 4]);
  });

  it("handles empty queries without calling the condition", () => {
    const world = new World();
    const source = world.query(query({ health: Health }));
    let calls = 0;
    function any(): boolean {
      calls++;
      return true;
    }

    expect(source.find(any)).toBeUndefined();
    expect(source.count(any)).toBe(0);
    world.despawn(world.spawn(Health()));
    expect(source.find(any)).toBeUndefined();
    expect(source.count(any)).toBe(0);
    expect(calls).toBe(0);
  });

  it("only calls the condition for entities passing changed() filters", () => {
    const world = new World();
    world.spawn(Health({ value: 1 }));
    const b = world.spawn(Health({ value: 2 }));
    world.spawn(Health({ value: 3 }), Elite);
    const single = world.query(query({ health: Health }).where(changed(Health)));
    const compound = world.query(query({ health: Health }).where(or(changed(Health), Dead)));
    single._setLastRunTick(world.changeTick);
    compound._setLastRunTick(world.changeTick);
    world.advanceTick();
    world.get(b, Health)!.value = 20;

    for(const source of [single, compound]) {
      const seen: number[] = [];
      function record({ health }: { readonly health: { readonly value: number } }): boolean {
        seen.push(health.value);
        return true;
      }
      expect(source.find(record)!.$entity).toBe(b);
      expect(source.count(record)).toBe(1);
      expect(seen).toEqual([20, 20]);
    }
  });

  it("marks components changed only through writes to the found row", () => {
    const world = new World();
    const a = world.spawn(Health({ value: 10 }), Body());
    const b = world.spawn(Health({ value: 90 }), Body());
    const changedHealth = world.query(query({ health: Health }).where(changed(Health)));
    const changedBody = world.query(query({ body: Body }).where(changed(Body)));
    changedHealth._setLastRunTick(world.changeTick);
    changedBody._setLastRunTick(world.changeTick);
    world.advanceTick();

    const source = world.query(query({ health: mut(Health), body: optional(mut(Body)) }));
    const found = source.find(({ health }) => health.value > 50)!;
    expect(found.health.value).toBe(90);
    expect(source.count(({ body }) => body?.active === true)).toBe(2);
    expect(source.find(() => false)).toBeUndefined();
    expect(changedHealth.count()).toBe(0);
    expect(changedBody.count()).toBe(0);

    found.health.value = 80;
    expect(changedHealth.entities()).toEqual([b]);
    expect(changedBody.count()).toBe(0);
    source.find(({ $entity }) => $entity === a)!.body!.position.x = 1;
    expect(changedBody.entities()).toEqual([a]);

    const readOnly = world.query(query({ health: Health })).find(() => true)!;
    expect(() => { (readOnly.health as { value: number }).value = 0; }).toThrow(/read-only/);
  });

  it("passes a read-only row to the condition, even for mut() terms", () => {
    const world = new World();
    const a = world.spawn(Health({ value: 10 }), Body({ position: [1, 2, 3], label: "first" }));
    const source = world.query(query({ health: mut(Health), body: mut(Body) }));
    let calls = 0;
    function condition(row: ConditionRow<typeof source.descriptor.shape>): boolean {
      calls++;
      expect(() => { (row.health as { value: number }).value = 0; }).toThrow(/read-only/);
      expect(() => { (row as { $entity: number }).$entity = 0; }).toThrow(TypeError);
      const body = row.body as unknown as { position: { x: number, set(x: number, y: number, z: number): void }, active: boolean, label: string };
      expect(() => { body.position.x = 9; }).toThrow(/read-only/);
      expect(() => body.position.set(9, 9, 9)).toThrow(/read-only/);
      expect(() => { body.active = false; }).toThrow(/read-only/);
      expect(() => { body.label = "changed"; }).toThrow(/read-only/);
      return row.$entity === a && row.body.label === "first" && row.body.position.z === 3;
    }

    expect(source.count(condition)).toBe(1);
    expect(source.find(condition)!.$entity).toBe(a);
    expect(calls).toBe(2);
  });

  it("returns a row borrowed like first()", () => {
    const world = new World();
    const a = world.spawn(Health({ value: 1 }));
    const b = world.spawn(Health({ value: 2 }), Elite);
    const source = world.query(query({ health: Health }));

    const first = source.first()!;
    const found = source.find(({ health }) => health.value === 2)!;
    expect(found).toBe(first);
    expect(first.$entity).toBe(b);
    // Scanning and failed searches leave the borrowed row where it is
    expect(source.count(() => true)).toBe(2);
    expect(source.find(() => false)).toBeUndefined();
    expect(found.$entity).toBe(b);
    source.get(a);
    expect(found.$entity).toBe(a);
  });

  it("supports nested calls from loop bodies and conditions", () => {
    const world = new World();
    const a = world.spawn(Health({ value: 1 }));
    const b = world.spawn(Health({ value: 2 }), Elite);
    const c = world.spawn(Health({ value: 3 }), Dead);
    const source = world.query(query({ health: Health }));
    const elites = world.query(query({ health: Health }).where(Elite));

    const seen: number[] = [];
    for(const row of source) {
      expect(source.find(({ health }) => health.value === 3)!.$entity).toBe(c);
      expect(source.count(({ health }) => health.value > row.health.value)).toBe(3 - row.health.value);
      expect(source.first()!.$entity).toBe(a);
      expect(elites.find(() => true)!.$entity).toBe(b);
      seen.push(row.health.value);
    }
    expect(seen).toEqual([1, 2, 3]);

    let loopRow: unknown;
    function reentrant({ health }: { readonly health: { readonly value: number } }): boolean {
      const value = health.value;
      expect(source.count(({ health }) => health.value > 1)).toBe(2);
      expect(source.find(({ health }) => health.value === 3)!.$entity).toBe(c);
      expect(source.first()!.$entity).toBe(a);
      expect(elites.count(() => true)).toBe(1);
      for(const other of source) expect(other).not.toBe(loopRow);
      expect(health.value).toBe(value);
      return value !== 1;
    }
    for(const row of source) {
      loopRow = row;
      const value = row.health.value;
      expect(source.count(reentrant)).toBe(2);
      expect(row.health.value).toBe(value);
    }
    // The loop has ended, so its row object may be reused
    loopRow = undefined;
    expect(source.find(reentrant)!.$entity).toBe(b);
  });

  it("throws on non-boolean results and on find() without a condition", () => {
    const world = new World();
    world.spawn(Health());
    const source = world.query(query({ health: Health }));

    for(const value of [1, 0, "", undefined, null, {}]) {
      expect(() => source.find(() => value as boolean)).toThrow(/must return a boolean/);
      expect(() => source.count(() => value as boolean)).toThrow(/must return a boolean/);
    }
    for(const argument of [undefined, null, true]) {
      expect(() => source.find(argument as never)).toThrow(/requires a condition/);
    }
  });

  it("propagates condition exceptions and reuses condition rows afterwards", () => {
    const world = new World();
    const a = world.spawn(Health({ value: 1 }));
    world.spawn(Health({ value: 2 }));
    const source = world.query(query({ health: mut(Health) }));
    // Two levels of nested calls never need more than two row objects, even after throws
    const rows = new Set<unknown>();
    function fail(row: unknown): boolean {
      rows.add(row);
      throw new Error("condition failed");
    }
    function pass(row: unknown): boolean {
      rows.add(row);
      return true;
    }
    function nested(condition: (row: unknown) => boolean): number {
      return source.count(row => {
        rows.add(row);
        return source.find(condition) !== undefined;
      });
    }

    expect(() => source.find(fail)).toThrow("condition failed");
    expect(() => source.count(fail)).toThrow("condition failed");
    expect(() => nested(fail)).toThrow("condition failed");
    for(let i = 0; i < 3; i++) {
      expect(source.find(pass)!.$entity).toBe(a);
      expect(source.count(pass)).toBe(2);
      expect(nested(pass)).toBe(2);
    }
    expect(rows.size).toBe(2);
  });

  it("follows the change-detection baseline inside systems", () => {
    const seen: Array<[number | undefined, number]> = [];
    const game = createGame({ mode: "test" })
      .addSystem(Update, system({ q: query({ health: Health }).where(changed(Health)) }, ({ q }) => {
        const low = q.find(({ health }) => health.value < 25);
        seen.push([low?.$entity, q.count(({ health }) => health.value < 25)]);
      }))
      .start();
    const low = game.world.spawn(Health({ value: 10 }));
    game.world.spawn(Health({ value: 90 }));

    game.frame(0.01);
    game.frame(0.01);

    expect(seen).toEqual([[low, 1], [undefined, 0]]);
  });

  it("types the condition row as read-only and restricted to the declared shape", () => {
    const world = new World();
    world.spawn(Health(), Body());
    const source = world.query(query({ health: mut(Health), body: optional(mut(Body)) }));
    const readOnly = world.query(query({ health: Health }));
    const found = source.find(({ health, body }) => health.value < 200 && body?.position.x === 0)!;
    found.health.value = 1;
    found.body?.position.set(1, 1, 1);
    const total: number = source.count(({ $entity }) => $entity > 0);
    expect(total).toBe(1);

    // Compile-time rejections (typechecked, never executed at runtime)
    function _typeChecks(): void {
      // @ts-expect-error undeclared field
      source.find(row => row.velocity !== undefined);
      // @ts-expect-error undeclared field
      source.count(({ velocity }) => velocity !== undefined);
      // @ts-expect-error scalar writes are rejected on mut() terms
      source.find(row => { row.health.value = 1; return true; });
      // @ts-expect-error composite writes are rejected on mut() terms
      source.count(row => { row.body?.position.set(1, 1, 1); return true; });
      // @ts-expect-error row slots are read-only
      source.find(row => { row.body = undefined; return true; });
      // @ts-expect-error $entity is read-only
      source.count(row => { row.$entity = found.$entity; return true; });
      // @ts-expect-error optional terms must be narrowed
      source.find(row => row.body.active);
      // @ts-expect-error conditions must return a boolean
      source.find(row => row.health.value);
      // @ts-expect-error no truthiness coercion of optional booleans
      source.count(row => row.body?.active);
      // @ts-expect-error find() requires a condition
      source.find();
      // @ts-expect-error components are not conditions
      source.count(Health);
      // @ts-expect-error found rows keep the query's mutability
      readOnly.find(() => true)!.health.value = 1;
    }
    expect(typeof _typeChecks).toBe("function");
  });

  it("tracks component revisions on cursor writes only when opted in", () => {
    const world = new World();
    const Untracked = Component.Struct("UntrackedRev", {
      n: f32(0),
      flag: bool(false),
      label: managed<string>(() => "a"),
      pos: vec3(0, 0, 0)
    });
    const entity = world.spawn(Untracked(), Visibility({ mode: "visible" }));
    const loc = { arch: undefined as import("../src/ecs/archetype.ts").Archetype | undefined, row: -1 };
    world._locateEntity(entity, loc);
    const arch = loc.arch!;

    const untrackedBefore = arch.getComponentRevision(Untracked.id);
    const visBefore = arch.getComponentRevision(Visibility.id);
    const ivBefore = arch.getComponentRevision(InheritedVisibility.id);

    const untrackedQ = world.query(query({ u: mut(Untracked) }));
    for(const row of untrackedQ) {
      row.u.n = 42;
      row.u.flag = true;
      row.u.label = "b";
      row.u.pos.x = 5;
      row.u.pos.set(1, 2, 3);
    }
    expect(arch.getComponentRevision(Untracked.id)).toBe(untrackedBefore);

    const visQ = world.query(query({ v: mut(Visibility), iv: mut(InheritedVisibility) }));
    for(const row of visQ) {
      row.v.mode = "hidden";
      row.iv.visible = false;
    }
    expect(arch.getComponentRevision(Visibility.id)).toBe(visBefore + 1);
    expect(arch.getComponentRevision(InheritedVisibility.id)).toBe(ivBefore + 1);

    const packedComponents = [
      Component.Struct("PackedVec2", { v: vec2(0, 0) }),
      Component.Struct("PackedVec3", { v: vec3(0, 0, 0) }),
      Component.Struct("PackedVec4", { v: vec4(0, 0, 0, 0) }),
      Component.Struct("PackedQuat", { q: quat(0, 0, 0, 1) }),
      Component.Struct("PackedMat4", { m: mat4() }),
      Component.Struct("PackedColor", { c: color(1, 1, 1, 1) })
    ];
    for(const def of packedComponents) {
      expect(() => enableComponentRevisionTracking(def)).toThrow(/packed view kind/);
    }

    const OptedIn = Component.Struct("OptedInRev", { n: f32(0) });
    enableComponentRevisionTracking(OptedIn);
    const optedEntity = world.spawn(OptedIn());
    const optedLoc = { arch: undefined as import("../src/ecs/archetype.ts").Archetype | undefined, row: -1 };
    world._locateEntity(optedEntity, optedLoc);
    const optedArch = optedLoc.arch!;
    const optedBefore = optedArch.getComponentRevision(OptedIn.id);
    for(const row of world.query(query({ o: mut(OptedIn) }))) {
      row.o.n = 7;
    }
    expect(optedArch.getComponentRevision(OptedIn.id)).toBe(optedBefore + 1);
  });
});

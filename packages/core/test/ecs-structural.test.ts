// Behaviour of spawn, add, remove and despawn that a faster implementation has to keep.
// Every case spawns its combination more than once, so that a cached resolution is exercised too.
import { describe, expect, it } from "bun:test";
import {
  bool,
  Commands,
  Component,
  entityGeneration,
  entityIndex,
  f32,
  i32,
  managed,
  query,
  vec2,
  vec3,
  World,
  type AnyComponentDef,
  type ComponentInput,
  type Entity,
  type Spawnable,
  type StructComponentDef,
  type TagComponentDef
} from "../src/ecs/index.ts";

/** Component names of every archetype, in creation order, with its entities in row order. */
function layout(world: World): Array<[string, Entity[]]> {
  return Array.from(world._archetypes(), arch => [
    Array.from(arch.components.values(), def => def.name).join("+"),
    Array.from(arch.entities.subarray(0, arch.count)) as Entity[]
  ]);
}

function archetypeOf(world: World, entity: Entity) {
  const out: { arch: ReturnType<World["_archetypes"]> extends IterableIterator<infer A> ? A | undefined : never, row: number } = {
    arch: undefined,
    row: -1
  };
  world._locateEntity(entity, out);
  return { arch: out.arch!, row: out.row };
}

function changedTick(world: World, entity: Entity, def: AnyComponentDef): number {
  const { arch, row } = archetypeOf(world, entity);
  return arch.changedTicks.get(def.id)![row]!;
}

describe("spawn input resolution", () => {
  const Value = Component.Struct("InValue", { v: f32(1), w: f32(2) });
  const Flag = Component.Tag("InFlag");
  const Needs = Component.Tag("InNeeds", { requires: [() => Value({ v: 10, w: 20 })] });

  it("lets explicit inputs override requires defaults in either order", () => {
    const world = new World();
    for(let i = 0; i < 3; i++) {
      const before = world.spawn(Value({ v: 5 }), Needs);
      const after = world.spawn(Needs, Value({ v: 6 }));
      const only = world.spawn(Needs);
      expect([world.get(before, Value)!.v, world.get(before, Value)!.w]).toEqual([5, 2]);
      expect([world.get(after, Value)!.v, world.get(after, Value)!.w]).toEqual([6, 2]);
      expect([world.get(only, Value)!.v, world.get(only, Value)!.w]).toEqual([10, 20]);
    }
  });

  it("keeps the last of duplicate inputs, without merging them", () => {
    const world = new World();
    for(let i = 0; i < 3; i++) {
      const entity = world.spawn(Value({ v: 5, w: 6 }), Flag, Value({ v: 7 }), Flag());
      expect([world.get(entity, Value)!.v, world.get(entity, Value)!.w]).toEqual([7, 2]);
      expect(world.has(entity, Flag)).toBe(true);
      const reset = world.spawn(Value({ v: 5 }), Value as unknown as ComponentInput);
      // A bare struct definition is not an input, and is ignored.
      expect(world.get(reset, Value)!.v).toBe(5);
    }
  });

  it("flattens nested arrays and accepts tags bare or called", () => {
    const world = new World();
    for(let i = 0; i < 3; i++) {
      const entity = world.spawn([[Value({ v: 3 })], []], [[[Flag()]]]);
      expect(world.get(entity, Value)!.v).toBe(3);
      expect(world.has(entity, Flag)).toBe(true);
      expect(world.spawn([[], []], [])).toBeGreaterThan(0);
    }
    expect(layout(world).map(([name]) => name)).toEqual(["", "InValue+InFlag"]);
  });

  it("leaves an entity without components in the empty archetype", () => {
    const Rel = Component.Relation("InRel");
    const world = new World();
    const target = world.spawn();
    for(let i = 0; i < 3; i++) {
      const nothing = world.spawn([], [[]]);
      const related = world.spawn(Rel(target));
      expect(world.targets(related, Rel)).toEqual([target]);
      expect(layout(world)[0]![1].slice(-2)).toEqual([nothing, related]);
    }
    expect(world.archetypeCount).toBe(1);
  });

  it("writes components in first-occurrence order, explicit before required", () => {
    const calls: string[] = [];
    function logged(name: string) {
      return managed(() => {
        calls.push(name);
        return name;
      });
    }
    const Dep = Component.Struct("OrderDep", { a: logged("dep.a"), b: logged("dep.b") });
    const First = Component.Struct("OrderFirst", { a: logged("first.a") }, { requires: [() => Dep()] });
    const Second = Component.Struct("OrderSecond", { a: logged("second.a"), b: logged("second.b") });
    const world = new World();
    for(let i = 0; i < 3; i++) {
      calls.length = 0;
      world.spawn(Second(), First(), Second());
      expect(calls).toEqual(["second.a", "second.b", "first.a", "dep.a", "dep.b"]);
    }
  });

  it("creates managed defaults per entity and applies defaults field by field", () => {
    let made = 0;
    const Mixed = Component.Struct("InMixed", {
      list: managed<number[]>(() => [++made]),
      f: f32(1.5),
      n: i32(-3),
      on: bool(true),
      at: vec3(1, 2, 3),
      uv: vec2(4, 5)
    });
    const world = new World();
    const a = world.spawn(Mixed());
    const b = world.spawn(Mixed({ f: undefined, list: undefined }));
    const c = world.spawn(Mixed({ list: null as never, f: null as never, at: null as never, uv: { x: 8, y: 9 } }));
    expect(made).toBe(2);
    expect(world.get(a, Mixed)!.list).toEqual([1]);
    expect(world.get(b, Mixed)!.list).toEqual([2]);
    expect(world.get(b, Mixed)!.f).toBe(1.5);
    expect(world.get(c, Mixed)!.list).toBeNull();
    // null reaches a scalar as 0, and picks the default of a vector.
    expect(world.get(c, Mixed)!.f).toBe(0);
    expect(world.get(c, Mixed)!.at.z).toBe(3);
    expect(world.get(c, Mixed)!.uv.y).toBe(9);
    expect(world.get(c, Mixed)!.n).toBe(-3);
    expect(world.get(c, Mixed)!.on).toBe(true);
  });

  it("reads init objects during the call only", () => {
    const Holder = Component.Struct("InHolder", { v: f32(0), at: vec3(), list: managed<number[]>(() => []) });
    const world = new World();
    const init = { v: 1, at: [1, 1, 1] as [number, number, number], list: [1] };
    const a = world.spawn(Holder(init));
    init.v = 2;
    init.at[0] = 2;
    const b = world.spawn(Holder(init));
    init.v = 3;
    init.at[1] = 3;
    init.list.push(2);
    expect([world.get(a, Holder)!.v, world.get(a, Holder)!.at.x]).toEqual([1, 1]);
    expect([world.get(b, Holder)!.v, world.get(b, Holder)!.at.x, world.get(b, Holder)!.at.y]).toEqual([2, 2, 1]);
    // Managed values are stored by reference.
    expect(world.get(a, Holder)!.list).toBe(init.list);
  });

  it("reads init objects after the requires factories have run", () => {
    const init = { v: 1 };
    const Target = Component.Struct("InLate", { v: f32(0) });
    const Bumps = Component.Tag("InBumps", { requires: [() => {
      init.v++;
      return Flag;
    }] });
    const world = new World();
    for(let i = 0; i < 3; i++) {
      const entity = world.spawn(Target(init), Bumps);
      expect(world.get(entity, Target)!.v).toBe(2 + i);
    }
  });
});

describe("requires factories", () => {
  it("run on every spawn and add, also when the component is already there", () => {
    const calls: string[] = [];
    const Leaf = Component.Struct("ReqLeaf", { v: f32(1) });
    const Mid = Component.Struct("ReqMid", { v: f32(2) }, { requires: [() => {
      calls.push("leaf");
      return Leaf({ v: 3 });
    }] });
    const Top = Component.Tag("ReqTop", { requires: [() => {
      calls.push("mid");
      return Mid({ v: 4 });
    }] });
    const world = new World();
    for(let i = 0; i < 3; i++) {
      calls.length = 0;
      const entity = world.spawn(Top);
      expect(calls).toEqual(["mid", "leaf"]);
      expect([world.get(entity, Mid)!.v, world.get(entity, Leaf)!.v]).toEqual([4, 3]);

      calls.length = 0;
      world.get(entity, Mid)!.v = 8;
      world.add(entity, Top);
      expect(calls).toEqual(["mid", "leaf"]);
      expect(world.get(entity, Mid)!.v).toBe(8);

      // A missing requirement of a component that is already there comes back.
      world.remove(entity, Leaf);
      calls.length = 0;
      world.add(entity, Top);
      expect(calls).toEqual(["mid", "leaf"]);
      expect([world.get(entity, Mid)!.v, world.get(entity, Leaf)!.v]).toEqual([8, 3]);

      // An explicit input still has its requirements expanded, once.
      calls.length = 0;
      const explicit = world.spawn(Mid({ v: 9 }), Top);
      expect(calls).toEqual(["leaf", "mid"]);
      expect(world.get(explicit, Mid)!.v).toBe(9);
    }
  });

  it("supply fresh init values on every call", () => {
    let next = 0;
    const Serial = Component.Struct("ReqSerial", { v: f32(0) });
    const Numbered = Component.Tag("ReqNumbered", { requires: [() => Serial({ v: ++next })] });
    const world = new World();
    const values = [0, 1, 2, 3].map(() => world.get(world.spawn(Numbered), Serial)!.v);
    expect(values).toEqual([1, 2, 3, 4]);
  });

  it("may return a different component on every call", () => {
    const Even = Component.Struct("ReqEven", { v: f32(0) });
    const Odd = Component.Tag("ReqOdd");
    let calls = 0;
    const Alternating = Component.Tag("ReqAlternating", {
      requires: [() => (calls++ % 2 === 0 ? Even({ v: calls }) : Odd)]
    });
    const world = new World();
    for(let i = 0; i < 6; i++) {
      const entity = world.spawn(Alternating);
      expect(world.has(entity, Even)).toBe(i % 2 === 0);
      expect(world.has(entity, Odd)).toBe(i % 2 === 1);
    }
    const entity = world.spawn();
    world.add(entity, Alternating);
    world.add(entity, Alternating);
    expect(world.has(entity, Even) && world.has(entity, Odd)).toBe(true);
    expect(layout(world).map(([name]) => name))
      .toEqual(["", "ReqEven+ReqAlternating", "ReqOdd+ReqAlternating", "ReqEven+ReqOdd+ReqAlternating"]);
  });

  it("let the first requirer pick the init", () => {
    const Shared = Component.Struct("ReqShared", { v: f32(0) });
    const Left = Component.Tag("ReqLeft", { requires: [() => Shared({ v: 1 })] });
    const Right = Component.Tag("ReqRight", { requires: [() => Shared({ v: 2 })] });
    const world = new World();
    for(let i = 0; i < 3; i++) {
      expect(world.get(world.spawn(Left, Right), Shared)!.v).toBe(1);
      expect(world.get(world.spawn(Right, Left), Shared)!.v).toBe(2);
    }
  });

  it("may return a bare struct definition or a relation", () => {
    const Bare = Component.Struct("ReqBare", { v: f32(7) });
    const Rel = Component.Relation("ReqRel");
    const world = new World();
    const anchor = world.spawn();
    const other = world.spawn();
    const Linked = Component.Tag("ReqLinked", {
      requires: [() => Rel(anchor), () => Bare as unknown as ComponentInput]
    });
    const seen: Entity[] = [];
    world.onRelationChange(Rel, (source, target) => {
      // Components are written before relations are added.
      expect(world.get(source, Bare)!.v).toBe(7);
      seen.push(target);
    });
    for(let i = 0; i < 3; i++) {
      seen.length = 0;
      const entity = world.spawn(Rel(other), Linked);
      expect(seen).toEqual([other, anchor]);
      expect(world.targets(entity, Rel)).toEqual([other, anchor]);
    }
  });

  it("report cycles, also after the same inputs resolved before", () => {
    let cyclic = false;
    const Plain = Component.Tag("CyclePlain");
    const Back: TagComponentDef = Component.Tag("CycleBack", { requires: [() => (cyclic ? Front : Plain)] });
    const Front: TagComponentDef = Component.Tag("CycleFront", { requires: [() => Back] });
    const world = new World();
    world.spawn(Front);
    const kept = world.spawn();
    world.add(kept, Front);
    const before = layout(world);
    const version = world.archetypeVersion;
    cyclic = true;
    for(let i = 0; i < 2; i++) {
      expect(() => world.spawn(Front)).toThrow("Circular component requirement detected involving \"CycleFront\"");
      expect(() => world.spawn(Back)).toThrow("Circular component requirement detected involving \"CycleBack\"");
      expect(() => world.add(kept, Front)).toThrow(/Circular component requirement/);
    }
    expect(layout(world)).toEqual(before);
    expect(world.archetypeVersion).toBe(version);
    cyclic = false;
    expect(world.has(world.spawn(Front), Plain)).toBe(true);

    const Self: TagComponentDef = Component.Tag("CycleSelf", { requires: [() => Self] });
    expect(() => world.spawn(Self)).toThrow("Circular component requirement detected involving \"CycleSelf\"");
  });
});

describe("errors midway", () => {
  it("despawns the entity of a failed spawn and reuses its index", () => {
    let fail = false;
    function orFail<T>(value: T): T {
      if(fail) throw new Error("boom");
      return value;
    }
    const Flag = Component.Tag("ErrFlag");
    const ByFactory = Component.Tag("ErrFactory", { requires: [() => orFail(Flag)] });
    const ByDefault = Component.Struct("ErrDefault", { v: managed(() => orFail(1)) });
    const Rel = Component.Relation("ErrRel");
    const world = new World();
    const dead = world.spawn();
    world.despawn(dead);
    const cases: ReadonlyArray<readonly [Spawnable[], RegExp]> = [
      [[ByFactory], /boom/],
      [[Flag, ByDefault()], /boom/],
      [[Flag, Rel(dead)], /dead entity/]
    ];
    for(const [inputs, error] of cases) {
      // The first spawn of the combination succeeds where it can, so that the failing one is a repeat.
      if(error.source === "boom") world.spawn(...inputs);
      for(let i = 0; i < 2; i++) {
        const probe = world.spawn();
        world.despawn(probe);
        const count = world.entityCount;
        fail = true;
        expect(() => world.spawn(...inputs)).toThrow(error);
        fail = false;
        expect(world.entityCount).toBe(count);
        const next = world.spawn();
        expect(entityIndex(next)).toBe(entityIndex(probe));
        expect(entityGeneration(next)).toBe(entityGeneration(probe) + 2);
      }
    }
  });

  it("rejects an invalid input without affecting later calls", () => {
    const A = Component.Tag("BadA");
    const B = Component.Struct("BadB", { v: f32(0) });
    const C = Component.Tag("BadC");
    const world = new World();
    const invalid = undefined as unknown as TagComponentDef;
    for(let i = 0; i < 2; i++) {
      const entity = world.spawn(A, B());
      const count = world.entityCount;
      expect(() => world.spawn(A, invalid)).toThrow(TypeError);
      expect(() => world.spawn([B(), [invalid]])).toThrow(TypeError);
      expect(world.entityCount).toBe(count);
      expect(() => world.add(entity, C, invalid)).toThrow(TypeError);
      expect(world.has(entity, C)).toBe(false);
      expect(() => world.remove(entity, A, invalid)).toThrow(TypeError);
      expect([world.has(entity, A), world.has(entity, B)]).toEqual([true, true]);

      world.add(entity, C);
      expect([world.has(entity, A), world.has(entity, B), world.has(entity, C)]).toEqual([true, true, true]);
      world.remove(entity, B);
      expect([world.has(entity, A), world.has(entity, B), world.has(entity, C)]).toEqual([true, false, true]);

      // A combination that was resolved before, straight after a call that failed halfway.
      world.spawn(A, C);
      expect(() => world.remove(entity, A, invalid)).toThrow(TypeError);
      const only = world.spawn(C);
      expect([world.has(only, A), world.has(only, C)]).toEqual([false, true]);
    }
  });

  it("leaves the empty archetype as if a failed spawn had passed through it", () => {
    const Throws = Component.Struct("BadDefault", { v: managed<number>(() => {
      throw new Error("boom");
    }) });
    const world = new World();
    const bare = world.spawn();
    for(let i = 1; i <= 2; i++) {
      expect(() => world.spawn(Throws())).toThrow("boom");
      expect(layout(world)).toEqual([["", [bare]], ["BadDefault", []]]);
      expect(Array.from(world._archetypes(), arch => arch.rowRevision)).toEqual([1 + i * 2, i * 2]);
    }
  });

  it("changes nothing when add() is given an invalid relation", () => {
    const Value = Component.Struct("ErrValue", { v: f32(1) });
    const Added = Component.Struct("ErrAdded", { v: f32(1) });
    const Tree = Component.Relation("ErrTree", { acyclic: true, exclusive: true });
    const Plain = Component.Relation("ErrPlain");
    const world = new World();
    const parent = world.spawn();
    const other = world.spawn();
    const dead = world.spawn();
    world.despawn(dead);
    const entity = world.spawn(Value({ v: 3 }), Tree(parent));
    const child = world.spawn(Tree(entity));
    const ByRequires = Component.Tag("ErrByRequires", { requires: [() => Plain(dead)] });
    const events: string[] = [];
    world.onRelationChange(Tree, (_source, _target, kind) => events.push(kind));
    world.onRelationChange(Plain, (_source, _target, kind) => events.push(kind));
    const before = layout(world);
    const cases: ReadonlyArray<readonly [Spawnable[], RegExp]> = [
      [[Plain(other), Plain(dead)], /dead entity/],
      [[Tree(other), Tree(entity)], /Self-referential/],
      [[Tree(other), Tree(child)], /Cycle detected/],
      [[Plain(other), ByRequires], /dead entity/]
    ];
    for(const [relations, error] of cases) {
      expect(() => world.add(entity, Value({ v: 9 }), Added(), ...relations)).toThrow(error);
      expect(layout(world)).toEqual(before);
      expect(world.get(entity, Value)!.v).toBe(3);
      expect(world.targets(entity, Tree)).toEqual([parent]);
      expect(world.targets(entity, Plain)).toEqual([]);
    }
    expect(() => world.spawn(Plain(other), Plain(dead))).toThrow(/dead entity/);
    expect(world.sources(other, Plain)).toEqual([]);
    expect(events).toEqual([]);
  });

  it("leaves no values of a despawned entity when add() throws", () => {
    const Throws = Component.Struct("ErrThrows", {
      before: f32(1),
      v: managed<number>(() => {
        throw new Error("boom");
      }),
      after: f32(2)
    });
    const Value = Component.Struct("ErrLater", { v: f32(1), w: vec2(1, 2) });
    const Label = Component.Struct("ErrLabel", { text: managed(() => "default") });
    const world = new World();
    // Leaves its values behind in the row that the entities below get.
    function stale(): void {
      world.despawn(world.spawn(
        Throws({ before: 77, v: 77, after: 77 }), Value({ v: 77, w: [77, 77] }), Label({ text: "stale" })
      ));
    }
    function values(entity: Entity): unknown[] {
      const { arch, row } = archetypeOf(world, entity);
      const [a, b] = [arch.columns.get(Throws.id)!, arch.columns.get(Value.id)!];
      const w = b["w"] as Float32Array;
      const text = arch.columns.get(Label.id)!["text"]!;
      return [a["before"]![row], a["v"]![row], a["after"]![row], b["v"]![row], w[row * 2], w[row * 2 + 1], text[row]];
    }

    stale();
    const byFactory = world.spawn();
    expect(() => world.add(byFactory, Throws({ before: 5 }), Value({ v: 4 }), Label())).toThrow("boom");
    expect(values(byFactory)).toEqual([5, undefined, 2, 4, 1, 2, undefined]);
    world.despawn(byFactory);

    stale();
    const byValue = world.spawn();
    const invalid = { before: 6, v: 6, after: 6n as unknown as number };
    expect(() => world.add(byValue, Throws(invalid), Value({ v: 4 }), Label())).toThrow(TypeError);
    expect(values(byValue)).toEqual([1, 6, 2, 1, 1, 2, undefined]);
  });

  it("keeps the managed value of an existing component when its default throws", () => {
    let fail = false;
    const Label = Component.Struct("ErrKept", { text: managed(() => {
      if(fail) throw new Error("boom");
      return "default";
    }) });
    const world = new World();
    const entity = world.spawn(Label({ text: "mine" }));
    fail = true;
    expect(() => world.add(entity, Label())).toThrow("boom");
    expect(world.get(entity, Label)!.text).toBe("mine");
    fail = false;
    world.add(entity, Label());
    expect(world.get(entity, Label)!.text).toBe("default");
  });

  it("releases the remaining reservations when a flush throws", () => {
    const Value = Component.Struct("ErrFlush", { v: f32(0) });
    const Rel = Component.Relation("ErrFlushRel");
    const world = new World();
    const commands = new Commands(world);
    const dead = world.spawn();
    world.despawn(dead);
    for(let i = 0; i < 2; i++) {
      const first = commands.spawn(Value({ v: 1 }));
      const bad = commands.spawn(Value({ v: 2 }), Rel(dead));
      const last = commands.spawn(Value({ v: 3 }));
      const count = world.entityCount;
      expect(() => commands.flush()).toThrow(/dead entity/);
      expect([world.alive(first), world.alive(bad), world.alive(last)]).toEqual([true, false, false]);
      expect(world.entityCount).toBe(count + 1);
      expect(commands.pendingCount).toBe(0);
      // The failed entity was freed during its own spawn, the pending one afterwards.
      expect(entityIndex(world.spawn())).toBe(entityIndex(last));
      expect(entityIndex(world.spawn())).toBe(entityIndex(bad));
    }
  });
});

describe("relations on spawn and add", () => {
  it("keeps exclusive and acyclic rules and listener order", () => {
    const Parent = Component.Relation("RelParent", { exclusive: true, acyclic: true });
    const Flag = Component.Tag("RelFlag");
    const world = new World();
    const a = world.spawn();
    const b = world.spawn();
    const events: Array<[Entity, Entity, string]> = [];
    world.onRelationChange(Parent, (source, target, kind) => events.push([source, target, kind]));
    for(let i = 0; i < 3; i++) {
      events.length = 0;
      const child = world.spawn(Flag, Parent(a), Parent(b));
      expect(world.targets(child, Parent)).toEqual([b]);
      expect(events).toEqual([[child, a, "add"], [child, a, "remove"], [child, b, "add"]]);
      events.length = 0;
      world.add(child, Parent(b));
      expect(events).toEqual([]);
      expect(() => world.addRelation(b, Parent, child)).toThrow(/Cycle detected/);
    }
  });
});

describe("listeners on despawn", () => {
  it("report changes to entities that stay alive, not to despawned ones", () => {
    const Owned = Component.Relation("DespawnOwned", { onTargetDespawn: "cascade" });
    const Aim = Component.Relation("DespawnAim", { onTargetDespawn: "remove" });
    const Flag = Component.Tag("DespawnFlag");
    const world = new World();
    const events: unknown[][] = [];
    const parent = world.spawn(Flag);
    const child = world.spawn(Flag, Owned(parent));
    const grandchild = world.spawn(Flag, Owned(child), Aim(parent));
    const aiming = world.spawn(Aim(parent));
    const bystander = world.spawn();
    const alsoAiming = world.spawn(Aim(bystander), Flag);
    world.onRelationChange(Owned, (source, target, kind) => events.push(["Owned", source, target, kind]));
    world.onRelationChange(Aim, (source, target, kind) => events.push(["Aim", source, target, kind]));
    world.onComponentRemove(Flag, entity => events.push(["Flag", entity]));

    world.despawn(alsoAiming);
    expect(events).toEqual([]);
    expect(world.sources(bystander, Aim)).toEqual([]);

    world.despawn(child);
    expect(world.alive(grandchild)).toBe(false);
    expect(events).toEqual([]);
    expect(world.sources(parent, Owned)).toEqual([]);

    world.despawn(parent);
    expect(events).toEqual([["Aim", aiming, parent, "remove"]]);
    expect(world.targets(aiming, Aim)).toEqual([]);
  });
});

describe("change ticks and storage", () => {
  const A = Component.Struct("TickA", { v: f32(0) });
  const B = Component.Tag("TickB");
  const C = Component.Struct("TickC", { v: f32(0) });
  const D = Component.Tag("TickD", { requires: [() => A({ v: 9 })] });

  it("stamps new and explicitly added components only", () => {
    const world = new World();
    for(let i = 0; i < 3; i++) {
      const spawned = world.advanceTick();
      const entity = world.spawn(A(), B);
      expect([changedTick(world, entity, A), changedTick(world, entity, B)]).toEqual([spawned, spawned]);

      const added = world.advanceTick();
      world.add(entity, C());
      expect([A, B, C].map(def => changedTick(world, entity, def))).toEqual([spawned, spawned, added]);

      const again = world.advanceTick();
      world.add(entity, B);
      expect([A, B, C].map(def => changedTick(world, entity, def))).toEqual([spawned, again, added]);

      // A required component that is already there is left alone.
      const required = world.advanceTick();
      world.add(entity, D);
      expect([A, B, C, D].map(def => changedTick(world, entity, def))).toEqual([spawned, again, added, required]);
      expect(world.get(entity, A)!.v).toBe(0);

      world.advanceTick();
      world.remove(entity, B);
      expect([A, C, D].map(def => changedTick(world, entity, def))).toEqual([spawned, added, required]);
    }
  });

  it("creates only the target archetypes, in the order they were first needed", () => {
    const world = new World();
    const commands = new Commands(world);
    let version = world.archetypeVersion;
    function created(run: () => void): number {
      run();
      const delta = world.archetypeVersion - version;
      version = world.archetypeVersion;
      return delta;
    }
    expect(created(() => world.spawn(C(), B, A()))).toBe(1);
    expect(created(() => world.spawn(A(), C(), B))).toBe(0);
    expect(created(() => world.spawn(B))).toBe(1);
    let entity = 0 as Entity;
    expect(created(() => {
      entity = world.spawn(D);
    })).toBe(1);
    expect(created(() => world.add(entity, B, C()))).toBe(1);
    expect(created(() => world.remove(entity, D, D, B))).toBe(1);
    expect(created(() => {
      commands.spawn(D);
      commands.flush();
    })).toBe(0);
    expect(world.archetypeCount).toBe(6);
    expect(layout(world).map(([name]) => name))
      .toEqual(["", "TickA+TickB+TickC", "TickB", "TickA+TickD", "TickA+TickB+TickC+TickD", "TickA+TickC"]);
  });

  it("bumps rowRevision of every archetype an entity passes through", () => {
    const world = new World();
    function revisions(): number[] {
      return Array.from(world._archetypes(), arch => arch.rowRevision);
    }
    const first = world.spawn(A());
    expect(revisions()).toEqual([2, 1]);
    world.spawn(A());
    expect(revisions()).toEqual([4, 2]);
    world.spawn();
    expect(revisions()).toEqual([5, 2]);
    world.add(first, A());
    expect(revisions()).toEqual([5, 2]);
    world.add(first, B);
    expect(revisions()).toEqual([5, 3, 1]);
    world.remove(first, B);
    expect(revisions()).toEqual([5, 4, 2]);
  });

  it("reuses freed indices last-freed first with a higher generation", () => {
    const world = new World();
    const all = [0, 1, 2, 3].map(() => world.spawn(A(), B));
    world.despawn(all[1]!);
    world.despawn(all[3]!);
    world.despawn(all[0]!);
    const next = [0, 1, 2, 3].map(() => world.spawn(B, A()));
    expect(next.map(entityIndex)).toEqual([1, 4, 2, 5]);
    expect(next.map(entityGeneration)).toEqual([2, 2, 2, 1]);
  });

  it("keeps values through growth and moves", () => {
    const Big = Component.Struct("TickBig", { n: f32(0), label: managed<string>(() => "-"), at: vec3() });
    const world = new World();
    const all: Entity[] = [];
    for(let i = 0; i < 100; i++) all.push(world.spawn(Big({ n: i, label: `e${i}`, at: [i, 0, -i] })));
    for(let i = 0; i < 100; i += 3) world.add(all[i]!, B);
    for(let i = 0; i < 100; i += 7) world.despawn(all[i]!);
    for(let i = 0; i < 100; i++) {
      const view = world.get(all[i]!, Big);
      if(i % 7 === 0) expect(view).toBeUndefined();
      else expect([view!.n, view!.label, view!.at.x, view!.at.z]).toEqual([i, `e${i}`, i, -i]);
    }
  });
});

describe("component remove listeners", () => {
  it("run after the move, once per removed component, in argument order", () => {
    const A = Component.Tag("RemA");
    const B = Component.Struct("RemB", { v: f32(0) });
    const C = Component.Tag("RemC");
    const world = new World();
    const events: string[] = [];
    for(const def of [A, B, C]) {
      world.onComponentRemove(def, entity => {
        expect([world.has(entity, A), world.has(entity, B), world.has(entity, C)]).toEqual([false, false, true]);
        events.push(def.name);
      });
    }
    for(let i = 0; i < 3; i++) {
      events.length = 0;
      const entity = world.spawn(A, B(), C);
      world.remove(entity, B, A, B);
      expect(events).toEqual(["RemB", "RemA"]);
      world.remove(entity, A, B);
      expect(events).toEqual(["RemB", "RemA"]);
    }
  });

  it("may change the world while the others are still pending", () => {
    const A = Component.Tag("RemReA");
    const B = Component.Tag("RemReB");
    const C = Component.Tag("RemReC");
    const world = new World();
    const events: string[] = [];
    world.onComponentRemove(A, entity => {
      events.push("A");
      world.add(entity, C);
      world.remove(entity, C);
      world.spawn(A, B);
    });
    world.onComponentRemove(B, () => events.push("B"));
    world.onComponentRemove(C, () => events.push("C"));
    for(let i = 0; i < 3; i++) {
      events.length = 0;
      const entity = world.spawn(A, B);
      world.remove(entity, A, B);
      expect(events).toEqual(["A", "C", "B"]);
    }
  });
});

describe("re-entrancy", () => {
  const Value = Component.Struct("NestValue", { v: f32(0) });
  const Extra = Component.Struct("NestExtra", { v: f32(0) });
  const Flag = Component.Tag("NestFlag");

  it("sees the entity alive without components inside a requires factory", () => {
    const world = new World();
    const seen: Array<[number, number, number]> = [];
    const Watching = Component.Tag("NestWatching", { requires: [() => {
      seen.push([world.entityCount, world.query(query()).count(), world.query(query({ v: Value })).count()]);
      return Flag;
    }] });
    world.spawn(Value(), Watching);
    world.spawn(Value(), Watching);
    expect(seen).toEqual([[1, 1, 0], [2, 2, 1]]);
  });

  it("lets a requires factory spawn and add", () => {
    const world = new World();
    const other = world.spawn();
    let depth = 0;
    const nested: Entity[] = [];
    const Spawning: TagComponentDef = Component.Tag("NestSpawning", { requires: [() => {
      if(depth < 2) {
        depth++;
        nested.push(world.spawn(Value({ v: depth }), Spawning));
        world.add(other, Extra({ v: depth }), Flag);
        world.remove(other, Flag);
        depth--;
      }
      return Value({ v: 50 });
    }] });
    for(let i = 0; i < 3; i++) {
      nested.length = 0;
      const outer = world.spawn(Extra({ v: 7 }), Spawning);
      expect([world.get(outer, Value)!.v, world.get(outer, Extra)!.v]).toEqual([50, 7]);
      expect(nested.map(e => world.get(e, Value)!.v)).toEqual([2, 1]);
      expect(nested.every(e => world.has(e, Spawning) && !world.has(e, Extra))).toBe(true);
      expect(world.get(other, Extra)!.v).toBe(1);
    }
  });

  it("lets a default factory spawn and add", () => {
    const world = new World();
    const other = world.spawn();
    let inside = false;
    const Nesting: StructComponentDef<any> = Component.Struct("NestDefault", {
      child: managed<number>(() => {
        if(inside) return 0;
        inside = true;
        const child = world.spawn(Nesting(), Value({ v: 2 }));
        world.add(other, Value({ v: 3 }));
        world.remove(other, Value);
        inside = false;
        return child;
      }),
      after: f32(4)
    });
    for(let i = 0; i < 3; i++) {
      const outer = world.spawn(Value({ v: 1 }), Nesting(), Flag);
      const child = world.get(outer, Nesting)!.child as Entity;
      expect([world.get(outer, Value)!.v, world.get(outer, Nesting)!.after, world.has(outer, Flag)]).toEqual([1, 4, true]);
      expect([world.get(child, Value)!.v, world.get(child, Nesting)!.child, world.has(child, Flag)]).toEqual([2, 0, false]);
      expect(world.has(other, Value)).toBe(false);
    }
  });

  it("lets a relation listener spawn and add", () => {
    const Rel = Component.Relation("NestRel");
    const world = new World();
    const anchor = world.spawn();
    let inside = false;
    const made: Entity[] = [];
    world.onRelationChange(Rel, source => {
      if(inside) return;
      inside = true;
      made.push(world.spawn(Value({ v: 2 }), Rel(anchor), Flag));
      world.add(source, Extra({ v: 3 }));
      inside = false;
    });
    for(let i = 0; i < 3; i++) {
      made.length = 0;
      const entity = world.spawn(Value({ v: 1 }), Rel(anchor), Flag);
      expect([world.get(entity, Value)!.v, world.get(entity, Extra)!.v]).toEqual([1, 3]);
      expect([world.get(made[0]!, Value)!.v, world.has(made[0]!, Extra), world.has(made[0]!, Flag)]).toEqual([2, false, true]);
      expect(world.sources(anchor, Rel).slice(-2)).toEqual([entity, made[0]!]);
    }
  });
});

// A naive model of the storage rules, run against random operations.
describe("random spawn, add, remove and despawn", () => {
  interface ModelDef {
    readonly def: AnyComponentDef,
    readonly requires: ReadonlyArray<{ readonly index: number, readonly v: number | undefined }>
  }

  const defs: ModelDef[] = [];
  function define(struct: boolean, requires: ReadonlyArray<{ index: number, v?: number }> = []): void {
    const index = defs.length;
    const options = {
      requires: requires.map(r => () => {
        const target = defs[r.index]!.def;
        if(target.__kind === "tag") return target;
        return r.v === undefined ? target() : target({ v: r.v });
      })
    };
    const def = struct
      ? Component.Struct(`Model${index}`, { v: f32(index), w: managed(() => index * 2) }, options)
      : Component.Tag(`Model${index}`, options);
    defs.push({ def, requires: requires.map(r => ({ index: r.index, v: r.v })) });
  }
  define(true);
  define(false);
  define(true);
  define(false, [{ index: 0, v: 100 }]);
  define(true, [{ index: 3 }, { index: 1 }]);
  define(false, [{ index: 2 }]);
  define(true, [{ index: 0, v: 200 }, { index: 5 }]);
  define(false);

  interface Explicit { readonly index: number, readonly v: number | undefined }
  interface Cell { v: number, tick: number }
  interface ModelArchetype { readonly key: string, readonly ids: readonly number[], readonly rows: Entity[] }

  class Model {
    readonly archetypes: ModelArchetype[] = [{ key: "", ids: [], rows: [] }];
    readonly cells = new Map<Entity, Map<number, Cell>>();
    readonly home = new Map<Entity, ModelArchetype>();
    readonly free: Array<{ index: number, generation: number }> = [];
    nextIndex = 1;
    tick = 1;

    reserve(): Entity {
      const slot = this.free.pop() ?? { index: this.nextIndex++, generation: 1 };
      return (slot.generation * 0x100000000 + slot.index) as Entity;
    }

    private archetype(ids: readonly number[]): ModelArchetype {
      const sorted = [...ids].sort((a, b) => a - b);
      const key = sorted.join(",");
      let found = this.archetypes.find(a => a.key === key);
      if(!found) {
        found = { key, ids: sorted, rows: [] };
        this.archetypes.push(found);
      }
      return found;
    }

    private unrow(entity: Entity): void {
      const rows = this.home.get(entity)!.rows;
      const row = rows.indexOf(entity);
      const last = rows.pop()!;
      if(row < rows.length) rows[row] = last;
    }

    private move(entity: Entity, to: ModelArchetype): void {
      this.unrow(entity);
      to.rows.push(entity);
      this.home.set(entity, to);
    }

    commit(entity: Entity, inputs: readonly Explicit[]): void {
      this.archetypes[0]!.rows.push(entity);
      this.home.set(entity, this.archetypes[0]!);
      this.cells.set(entity, new Map());
      this.add(entity, inputs);
    }

    add(entity: Entity, inputs: readonly Explicit[]): void {
      const cells = this.cells.get(entity)!;
      const writes = new Map<number, number | undefined>();
      for(const input of inputs) writes.set(input.index, input.v);
      const visited = new Set<number>();
      function expand(index: number): void {
        if(visited.has(index)) return;
        visited.add(index);
        for(const req of defs[index]!.requires) {
          if(!writes.has(req.index) && !cells.has(req.index)) writes.set(req.index, req.v);
          expand(req.index);
        }
      }
      // A snapshot, since expand() adds to the map.
      for(const index of Array.from(writes.keys())) expand(index);
      const added = [...writes.keys()].filter(index => !cells.has(index));
      if(added.length > 0) this.move(entity, this.archetype([...cells.keys(), ...added]));
      for(const [index, v] of writes) {
        cells.set(index, { v: v ?? index, tick: this.tick });
      }
    }

    remove(entity: Entity, indices: readonly number[]): void {
      const cells = this.cells.get(entity)!;
      let removed = false;
      for(const index of indices) removed = cells.delete(index) || removed;
      if(removed) this.move(entity, this.archetype([...cells.keys()]));
    }

    despawn(entity: Entity): void {
      this.unrow(entity);
      this.home.delete(entity);
      this.cells.delete(entity);
      this.free.push({ index: entity >>> 0, generation: Math.floor(entity / 0x100000000) + 1 });
    }
  }

  function createRandom(seed: number): (limit: number) => number {
    let state = seed >>> 0;
    return limit => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 4294967296) * limit);
    };
  }

  function compare(world: World, model: Model): void {
    const actual = Array.from(world._archetypes(), arch => ({
      key: Array.from(arch.components.keys(), id => defs.findIndex(d => d.def.id === id)).join(","),
      rows: Array.from(arch.entities.subarray(0, arch.count))
    }));
    expect(actual).toEqual(model.archetypes.map(a => ({ key: a.key, rows: a.rows })));
    expect(world.entityCount).toBe(model.cells.size);
    for(const [entity, cells] of model.cells) {
      const { arch, row } = archetypeOf(world, entity);
      for(const [index, cell] of cells) {
        const def = defs[index]!.def;
        expect(arch.changedTicks.get(def.id)![row]).toBe(cell.tick);
        if(def.__kind !== "struct") continue;
        const cols = arch.columns.get(def.id)!;
        expect([cols.v![row], cols.w![row]]).toEqual([cell.v, index * 2]);
      }
    }
  }

  for(const seed of [1, 2, 3, 4, 5, 6]) {
    it(`matches the model (seed ${seed})`, () => {
      const random = createRandom(seed);
      const world = new World();
      const commands = new Commands(world);
      const model = new Model();
      const live: Entity[] = [];

      function inputs(): [Spawnable[], Explicit[]] {
        const real: Spawnable[] = [];
        const expected: Explicit[] = [];
        for(let n = random(5); n > 0; n--) {
          const index = random(defs.length);
          const def = defs[index]!.def;
          const v = def.__kind === "struct" && random(2) === 0 ? random(1000) : undefined;
          let input: Spawnable;
          if(def.__kind === "tag") input = random(2) === 0 ? def : def();
          else input = v === undefined ? def() : def({ v });
          real.push(random(4) === 0 ? [input] : input);
          expected.push({ index, v });
        }
        return [real, expected];
      }

      function removal(): number[] {
        const indices: number[] = [];
        for(let n = 1 + random(3); n > 0; n--) indices.push(random(defs.length));
        return indices;
      }

      for(let step = 0; step < 600; step++) {
        if(random(8) === 0) model.tick = world.advanceTick();
        const op = live.length === 0 ? 0 : random(live.length > 60 ? 8 : 6);
        if(op === 0 || op === 1) {
          const [real, expected] = inputs();
          const entity = model.reserve();
          model.commit(entity, expected);
          expect(world.spawn(...real)).toBe(entity);
          live.push(entity);
        } else if(op === 2) {
          const entity = live[random(live.length)]!;
          const [real, expected] = inputs();
          model.add(entity, expected);
          world.add(entity, ...real);
        } else if(op === 3) {
          const entity = live[random(live.length)]!;
          const indices = removal();
          model.remove(entity, indices);
          world.remove(entity, ...indices.map(i => defs[i]!.def));
        } else if(op === 4) {
          // Reservations are taken when queued, and everything else is applied in order.
          const queued: Array<() => void> = [];
          for(let n = 1 + random(4); n > 0; n--) {
            if(random(2) === 0) {
              const [real, expected] = inputs();
              const entity = model.reserve();
              expect(commands.spawn(...real)).toBe(entity);
              queued.push(() => model.commit(entity, expected));
              live.push(entity);
            } else {
              const entity = live[random(live.length)];
              if(entity === undefined) continue;
              const [real, expected] = inputs();
              commands.add(entity, ...real);
              queued.push(() => model.add(entity, expected));
            }
          }
          for(const apply of queued) apply();
          commands.flush();
        } else {
          const at = random(live.length);
          const entity = live[at]!;
          live.splice(at, 1);
          model.despawn(entity);
          expect(world.despawn(entity)).toBe(true);
        }
        if(step % 20 === 19) compare(world, model);
      }
      compare(world, model);
    });
  }
});

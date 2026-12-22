// Factories passed to components are user code that runs while an entity is being given its
// components. They may change the world, which moves rows and grows storage.
import { describe, expect, it } from "bun:test";
import { Component, f32, managed, World, type AnyComponentDef, type Entity, type StructComponentDef } from "../src/ecs/index.ts";

/** Every live entity has exactly one row, and lookups agree with it. */
function expectConsistent(world: World, entities: readonly Entity[]): void {
  const stored: Entity[] = [];
  const out: Parameters<World["_locateEntity"]>[1] = { arch: undefined, row: -1 };
  for(const arch of world._archetypes()) {
    for(let row = 0; row < arch.count; row++) {
      const entity = arch.entities[row] as Entity;
      stored.push(entity);
      world._locateEntity(entity, out);
      expect(out.arch).toBe(arch);
      expect(out.row).toBe(row);
    }
  }
  const alive = entities.filter(entity => world.alive(entity));
  expect(stored.sort((a, b) => a - b)).toEqual(alive.sort((a, b) => a - b));
  expect(world.entityCount).toBe(alive.length);
}

describe("a requires factory that changes the world", () => {
  const Value = Component.Struct("ReentrantValue", { v: f32(0) });
  const Other = Component.Struct("ReentrantOther", { v: f32(0) });

  /** A tag whose requires factory runs `action` and then asks for Value({ v: 50 }). */
  function acting(action: () => void): AnyComponentDef & { readonly __kind: "tag" } {
    return Component.Tag("ReentrantActing", { requires: [() => {
      action();
      return Value({ v: 50 });
    }] });
  }

  it("may despawn another entity of the archetype during add()", () => {
    const world = new World();
    const all = [1, 2, 3, 4].map(v => world.spawn(Other({ v })));
    world.add(all[3]!, acting(() => world.despawn(all[0]!)));
    expectConsistent(world, all);
    expect(all.slice(1).map(e => world.get(e, Other)!.v)).toEqual([2, 3, 4]);
    expect(world.get(all[3]!, Value)!.v).toBe(50);
    expect(world.has(all[1]!, Value)).toBe(false);
  });

  it("may despawn an empty entity during spawn()", () => {
    const world = new World();
    const all = [world.spawn(), world.spawn(), world.spawn()];
    all.push(world.spawn(Other({ v: 9 }), acting(() => world.despawn(all[0]!))));
    expectConsistent(world, all);
    expect(world.get(all[3]!, Other)!.v).toBe(9);
  });

  it("may add to and remove from the entity itself", () => {
    const world = new World();
    const entity = world.spawn(Other({ v: 1 }));
    const Extra = Component.Struct("ReentrantExtra", { v: f32(0) });
    world.add(entity, acting(() => {
      world.add(entity, Extra({ v: 5 }));
      world.remove(entity, Other);
    }));
    expectConsistent(world, [entity]);
    expect(world.has(entity, Other)).toBe(false);
    expect([world.get(entity, Extra)!.v, world.get(entity, Value)!.v]).toEqual([5, 50]);
  });

  it("keeps a required component that the factory added, and restores one it removed", () => {
    const world = new World();
    const adding = world.spawn();
    world.add(adding, acting(() => world.add(adding, Value({ v: 6 }))));
    expect(world.get(adding, Value)!.v).toBe(6);

    const removing = world.spawn(Value({ v: 7 }));
    world.add(removing, acting(() => world.remove(removing, Value)));
    expect(world.get(removing, Value)!.v).toBe(50);
    expectConsistent(world, [adding, removing]);
  });

  it("makes add() throw when it despawns the entity, even if the id is taken again", () => {
    for(const respawn of [false, true]) {
      const world = new World();
      const all = [world.spawn(Other({ v: 1 })), world.spawn(Other({ v: 2 }))];
      expect(() => world.add(all[0]!, acting(() => {
        world.despawn(all[0]!);
        if(respawn) all.push(world.spawn(Other({ v: 3 })));
      }))).toThrow("despawned while");
      expectConsistent(world, all);
      expect(world.get(all[1]!, Other)!.v).toBe(2);
      if(respawn) expect([world.get(all[2]!, Other)!.v, world.has(all[2]!, Value)]).toEqual([3, false]);
    }
  });

  it("makes spawn() throw when it despawns the entity being spawned", () => {
    const world = new World();
    const all = [world.spawn(Other({ v: 1 }))];
    expect(() => world.spawn(acting(() => {
      for(const arch of world._archetypes()) {
        if(arch.componentIds.length === 0) world.despawn(arch.entities[arch.count - 1] as Entity);
      }
    }))).toThrow("despawned while");
    expectConsistent(world, all);
    all.push(world.spawn(Other({ v: 2 })));
    expectConsistent(world, all);
  });
});

describe("a relation listener that changes the world", () => {
  it("makes spawn() throw when it despawns the entity before its next relation", () => {
    const world = new World();
    const Rel = Component.Relation("ReentrantRel");
    const all = [world.spawn(), world.spawn()];
    world.onRelationChange(Rel, (source, _target, kind) => { if(kind === "add") world.despawn(source); });
    expect(() => world.spawn(Rel(all[0]!), Rel(all[1]!))).toThrow("dead entity");
    expectConsistent(world, all);
    all.push(world.spawn());
    expectConsistent(world, all);
  });
});

describe("a managed default factory that changes the world", () => {
  const Other = Component.Struct("ReentrantDefaultOther", { v: f32(0) });
  let action: (() => void) | undefined;
  const Made: StructComponentDef<any> = Component.Struct("ReentrantMade", {
    before: f32(1),
    made: managed<string>(() => {
      const run = action;
      action = undefined;
      run?.();
      return "made";
    }),
    after: f32(2)
  });
  function values(world: World, entity: Entity): unknown[] {
    const row = world.get(entity, Made)!;
    return [row.before, row.made, row.after];
  }

  it("may despawn another entity of the archetype", () => {
    const world = new World();
    const all = [1, 2, 3].map(v => world.spawn(Made({ before: v }), Other({ v })));
    action = () => world.despawn(all[0]!);
    all.push(world.spawn(Made({ before: 4, after: 40 }), Other({ v: 4 })));
    expectConsistent(world, all);
    expect(all.slice(1).map(e => values(world, e))).toEqual([[2, "made", 2], [3, "made", 2], [4, "made", 40]]);
    expect(all.slice(1).map(e => world.get(e, Other)!.v)).toEqual([2, 3, 4]);
  });

  it("may grow the archetype", () => {
    const world = new World();
    const all: Entity[] = [];
    action = () => { for(let i = 0; i < 40; i++) all.push(world.spawn(Made(), Other())); };
    all.push(world.spawn(Made(), Other({ v: 4 })));
    expectConsistent(world, all);
    for(const entity of all) expect(values(world, entity)).toEqual([1, "made", 2]);
  });

  it("may move the entity, or remove the component being written", () => {
    const Extra = Component.Tag("ReentrantDefaultExtra");
    const world = new World();
    const moving = world.spawn();
    action = () => world.add(moving, Extra);
    world.add(moving, Made(), Other({ v: 3 }));
    expect([...values(world, moving), world.get(moving, Other)!.v, world.has(moving, Extra)]).toEqual([1, "made", 2, 3, true]);

    const removing = world.spawn();
    action = () => world.remove(removing, Made);
    world.add(removing, Made(), Other({ v: 3 }));
    expect([world.has(removing, Made), world.get(removing, Other)!.v]).toEqual([false, 3]);
    expectConsistent(world, [moving, removing]);
  });

  it("is checked again for relations it made invalid", () => {
    const world = new World();
    const Rel = Component.Relation("ReentrantDefaultRel");
    const all = [world.spawn(), world.spawn()];
    action = () => world.despawn(all[0]!);
    expect(() => world.add(all[1]!, Made(), Rel(all[0]!))).toThrow("dead entity");
    expect(values(world, all[1]!)).toEqual([1, "made", 2]);
    expect(world.targets(all[1]!, Rel)).toEqual([]);
    expectConsistent(world, all);
  });

  it("makes add() throw when it despawns the entity, and leaves one that takes the id alone", () => {
    const world = new World();
    const all = [world.spawn(Other({ v: 1 }))];
    action = () => {
      world.despawn(all[0]!);
      all.push(world.spawn(Made({ made: "own", after: 9 }), Other({ v: 5 })));
    };
    expect(() => world.add(all[0]!, Made({ after: 7 }), Other({ v: 6 }))).toThrow("despawned while");
    expectConsistent(world, all);
    expect([...values(world, all[1]!), world.get(all[1]!, Other)!.v]).toEqual([1, "own", 9, 5]);
  });
});

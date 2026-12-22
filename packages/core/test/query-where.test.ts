// where() views over resolved queries. TypeScript kernels stand in for compiled ones, so no
// native host is needed.
import { describe, expect, it } from "bun:test";
import { createGame, system, Update } from "../src/app/index.ts";
import {
  bool,
  changed,
  color,
  Component,
  entityRef,
  f32,
  handle,
  i32,
  managed,
  mat4,
  mut,
  not,
  optional,
  quat,
  query,
  u32,
  vec2,
  vec3,
  vec4,
  World,
  type Float32Column,
  type Float64Column,
  type Int32Column,
  type QueryView
} from "../src/ecs/index.ts";
import { acquireSelection, columnRef, releaseSelection, type RowSelection } from "../src/math/filter.ts";
import { defineFilter, lessThan, withinCircle, type ColumnRef, type FilterDescriptor } from "../src/math/index.ts";

function valueAt(column: Float32Column, row: number): number {
  return column.data[column.offset + row * column.stride]!;
}

/** Row counts of the archetypes each kernel call saw. */
const calls: number[] = [];

const below = defineFilter((selected: Uint32Array, count: number, values: Float32Column, limit: number) => {
  calls.push(count);
  let kept = 0;
  for(let i = 0; i < count; i++) {
    const row = selected[i]!;
    if(valueAt(values, row) < limit) selected[kept++] = row;
  }
  return kept;
});

const above = defineFilter((selected: Uint32Array, count: number, values: Float32Column, limit: number) => {
  let kept = 0;
  for(let i = 0; i < count; i++) {
    const row = selected[i]!;
    if(valueAt(values, row) > limit) selected[kept++] = row;
  }
  return kept;
});

const Health = Component.Struct("WhereHealth", { value: f32(100) });
const Armor = Component.Struct("WhereArmor", { value: f32(0) });
const Enemy = Component.Tag("WhereEnemy");
const Elite = Component.Tag("WhereElite");
const Dead = Component.Tag("WhereDead");

/** Three archetypes, with health below 25 in the first and last. */
function createEnemies() {
  const world = new World();
  const a = world.spawn(Health({ value: 90 }), Enemy);
  const b = world.spawn(Health({ value: 10 }), Enemy);
  const c = world.spawn(Health({ value: 50 }), Enemy, Elite);
  const d = world.spawn(Health({ value: 20 }), Enemy);
  const e = world.spawn(Health({ value: 5 }), Enemy, Armor({ value: 3 }));
  const enemies = world.query(query({ health: mut(Health), armor: optional(Armor), enemy: Enemy }));
  return { world, enemies, a, b, c, d, e };
}

/** The selection the next traversal will borrow. It changes if one is leaked. */
function nextSelection(): RowSelection {
  const selection = acquireSelection();
  releaseSelection(selection);
  return selection;
}

function freeFrames(source: unknown): number {
  return (source as { cursorPool: unknown[] }).cursorPool.length;
}

function ids(view: QueryView<any>): number[] {
  const seen: number[] = [];
  for(const row of view) seen.push(row.$entity);
  return seen;
}

describe("query where() views", () => {
  it("yields the passing rows of every archetype in storage order", () => {
    const { enemies, a, b, c, d, e } = createEnemies();
    const weak = enemies.where(({ health }) => below(health.value, 25));

    expect(ids(weak)).toEqual([b, d, e]);
    expect(weak.entities()).toEqual([b, d, e]);
    expect(weak.count()).toBe(3);
    expect(weak.first()!.$entity).toBe(b);
    expect(ids(enemies)).toEqual([a, b, d, c, e]);
    expect(enemies.count()).toBe(5);
  });

  it("runs the callback once and the filters on every traversal", () => {
    const { world, enemies, b, d, e } = createEnemies();
    let built = 0;
    const weak = enemies.where(({ health }) => {
      built++;
      return below(health.value, 25);
    });
    calls.length = 0;
    expect(ids(weak)).toEqual([b, d, e]);
    expect(calls).toEqual([3, 1, 1]);
    world.get(b, Health)!.value = 80;
    expect(ids(weak)).toEqual([d, e]);

    // Archetypes created after where() are traversed too
    const f = world.spawn(Health({ value: 1 }), Enemy, Elite, Armor());
    expect(ids(weak)).toEqual([d, e, f]);
    expect(built).toBe(1);
  });

  it("ANDs arrays and chained calls, in order", () => {
    const { enemies, d, e } = createEnemies();
    const array = enemies.where(({ health }) => [below(health.value, 25), above(health.value, 4), below(health.value, 21)]);
    const chained = enemies
      .where(({ health }) => below(health.value, 25))
      .where(({ health }) => above(health.value, 4))
      .where(({ health }) => below(health.value, 21));
    expect(ids(array)).toEqual(ids(chained));
    expect(ids(enemies.where(({ health }) => [below(health.value, 25), above(health.value, 10)]))).toEqual([d]);
    expect(ids(enemies.where(({ health }) => [below(health.value, 25), below(health.value, 6)]))).toEqual([e]);

    // Narrowing a view leaves it as it was
    const weak = enemies.where(({ health }) => below(health.value, 25));
    weak.where(({ health }) => below(health.value, 0));
    expect(weak.count()).toBe(3);
  });

  it("supports find, count, single, exists, get and pairs", () => {
    const { world, enemies, a, b, d, e } = createEnemies();
    const weak = enemies.where(({ health }) => below(health.value, 25));
    const none = enemies.where(({ health }) => below(health.value, 0));

    expect(weak.find(({ health }) => health.value > 10)!.$entity).toBe(d);
    expect(weak.find(({ health }) => health.value > 90)).toBeUndefined();
    expect(weak.count(({ health }) => health.value < 15)).toBe(2);
    expect(weak.exists()).toBe(true);
    expect(none.exists()).toBe(false);
    expect(none.first()).toBeUndefined();
    expect(none.find(() => true)).toBeUndefined();
    expect(none.count()).toBe(0);
    expect(none.entities()).toEqual([]);
    expect([...none]).toEqual([]);
    expect(() => none.find(() => 1 as unknown as boolean)).not.toThrow();
    expect(() => weak.find(() => 1 as unknown as boolean)).toThrow(/must return a boolean/);
    expect(() => weak.find(undefined as never)).toThrow(/requires a condition/);

    expect(enemies.where(({ health }) => above(health.value, 80)).single().$entity).toBe(a);
    expect(() => none.single()).toThrow(/found 0/);
    expect(() => weak.single()).toThrow(/found more than 1/);
    // One match in each of two archetypes
    expect(() => enemies.where(({ health }) => [below(health.value, 11), above(health.value, 1)]).single())
      .toThrow(/found more than 1/);

    expect(weak.get(b)!.health.value).toBe(10);
    expect(weak.get(a)).toBeUndefined();
    expect(weak.get(world.spawn(Health({ value: 1 })))).toBeUndefined();
    world.despawn(d);
    expect(weak.get(d)).toBeUndefined();

    const pairs: number[][] = [];
    for(const [left, right] of weak.pairs()) pairs.push([left.$entity, right.$entity]);
    expect(pairs).toEqual([[b, e]]);
  });

  it("shares the source query's lookup row", () => {
    const { enemies, a, b } = createEnemies();
    const row = enemies.first()!;
    expect(row.$entity).toBe(a);
    expect(enemies.where(({ health }) => below(health.value, 25)).first()).toBe(row);
    expect(row.$entity).toBe(b);
    // Counting and existence checks do not move it
    const elite = enemies.where(({ health }) => above(health.value, 80));
    expect(elite.count()).toBe(1);
    expect(elite.exists()).toBe(true);
    expect(row.$entity).toBe(b);
  });

  it("evaluates one archetype at a time, when a traversal reaches it", () => {
    const { world, enemies, b, d, e } = createEnemies();
    const weak = enemies.where(({ health }) => below(health.value, 25));

    calls.length = 0;
    const seen: number[] = [];
    for(const row of weak) {
      if(row.$entity === b) {
        expect(calls).toEqual([3]);
        // A later row of the same archetype was already selected
        world.get(d, Health)!.value = 99;
        // A later archetype has not been filtered yet
        world.get(e, Health)!.value = 99;
      }
      seen.push(row.$entity);
    }
    expect(seen).toEqual([b, d]);
    expect(ids(weak)).toEqual([b]);
  });

  it("does not add a row that starts passing after its archetype was filtered", () => {
    const { world, enemies, b, d, e } = createEnemies();
    const weak = enemies.where(({ health }) => below(health.value, 15));
    const seen: number[] = [];
    for(const row of weak) {
      if(row.$entity === b) world.get(d, Health)!.value = 1;
      seen.push(row.$entity);
    }
    expect(seen).toEqual([b, e]);
    expect(ids(weak)).toEqual([b, d, e]);
  });

  it("counts from kernel results and stops at the first archetype with a match", () => {
    const { enemies } = createEnemies();
    const weak = enemies.where(({ health }) => below(health.value, 25));

    for(const [traverse, expected] of [
      [() => weak.count(), [3, 1, 1]],
      [() => weak.first(), [3]],
      [() => weak.exists(), [3]],
      [() => weak.find(() => true), [3]]
    ] as const) {
      calls.length = 0;
      traverse();
      expect(calls).toEqual([...expected]);
    }

    // The second archetype has no match, so the search goes on to the third
    calls.length = 0;
    expect(enemies.where(({ health }) => below(health.value, 6)).exists()).toBe(true);
    expect(calls).toEqual([3, 1, 1]);
  });

  it("never matches an entity lacking a filtered optional component", () => {
    const { enemies, e } = createEnemies();
    let kernelCalls = 0;
    const spy = defineFilter((_selected: Uint32Array, count: number, values: Float32Column) => {
      kernelCalls++;
      expect(values).toBeDefined();
      return count;
    });
    const armored = enemies.where(({ armor }) => spy(armor.value));
    expect(ids(armored)).toEqual([e]);
    expect(armored.count()).toBe(1);
    expect(armored.first()!.armor!.value).toBe(3);
    expect(armored.entities()).toEqual([e]);
    expect(kernelCalls).toBe(4);

    kernelCalls = 0;
    const lacking = enemies.entities().filter(entity => entity !== e);
    for(const entity of lacking) expect(armored.get(entity)).toBeUndefined();
    expect(kernelCalls).toBe(0);

    // Narrowing keeps the requirement
    expect(ids(armored.where(({ health }) => below(health.value, 1000)))).toEqual([e]);
    // Filtering only required fields does not add one
    expect(enemies.where(({ health }) => below(health.value, 1000)).count()).toBe(5);
  });

  it("applies declaration-time filters, including changed()", () => {
    const world = new World();
    const a = world.spawn(Health({ value: 10 }), Enemy);
    const b = world.spawn(Health({ value: 20 }), Enemy);
    const c = world.spawn(Health({ value: 30 }), Enemy, Elite);
    world.spawn(Health({ value: 1 }), Enemy, Dead);
    const alive = world.query(query({ health: Health }).where(Enemy, not(Dead)));
    expect(ids(alive.where(({ health }) => below(health.value, 100)))).toEqual([a, b, c]);

    const changedOnly = world.query(query({ health: Health }).where(changed(Health), not(Dead)));
    // Made before the baseline moves, to show that a view reads its source's baseline
    const view = changedOnly.where(({ health }) => below(health.value, 25));
    changedOnly._setLastRunTick(world.changeTick);
    world.advanceTick();
    expect(ids(view)).toEqual([]);
    world.get(b, Health)!.value = 21;
    world.get(c, Health)!.value = 40;

    expect(ids(view)).toEqual([b]);
    expect(view.count()).toBe(1);
    expect(view.exists()).toBe(true);
    expect(view.first()!.$entity).toBe(b);
    expect(view.single().$entity).toBe(b);
    expect(view.entities()).toEqual([b]);
    expect(view.find(() => true)!.$entity).toBe(b);
    expect(view.count(() => true)).toBe(1);
    expect(view.get(b)!.$entity).toBe(b);
    expect(view.get(a)).toBeUndefined();
    expect(view.get(c)).toBeUndefined();
    expect([...view.pairs()]).toEqual([]);

    const either = world.query(query({ health: Health }).where(changed(Health), changed(Enemy)));
    either._setLastRunTick(world.changeTick);
    expect(either.where(({ health }) => below(health.value, 25)).count()).toBe(0);
  });

  it("marks changed only what is written, never what is filtered", () => {
    const { world, enemies, b, d } = createEnemies();
    const changedHealth = world.query(query({ health: Health }).where(changed(Health)));
    changedHealth._setLastRunTick(world.changeTick);
    world.advanceTick();

    const weak = enemies.where(({ health }) => below(health.value, 25));
    for(const { health } of weak) expect(health.value).toBeLessThan(25);
    weak.count();
    weak.entities();
    weak.first();
    weak.find(() => false);
    expect(changedHealth.count()).toBe(0);

    weak.get(b)!.health.value = 11;
    for(const row of weak) {
      if(row.$entity === d) row.health.value = 21;
    }
    expect(changedHealth.entities()).toEqual([b, d]);

    const readOnly = world.query(query({ health: Health })).where(({ health }) => below(health.value, 25));
    for(const row of readOnly) {
      expect(() => { (row.health as { value: number }).value = 0; }).toThrow(/read-only/);
    }
  });

  it("keeps rows valid across nested traversals of views and their source", () => {
    const { enemies } = createEnemies();
    const weak = enemies.where(({ health }) => below(health.value, 25));
    const strong = enemies.where(({ health }) => above(health.value, 25));
    const before = nextSelection();

    const seen: number[] = [];
    for(const outer of weak) {
      const value = outer.health.value;
      expect([...weak].length).toBe(3);
      const inner: number[] = [];
      for(const other of strong) inner.push(other.health.value);
      expect(inner).toEqual([90, 50]);
      for(const same of weak) {
        expect(weak.count()).toBe(3);
        if(same.health.value !== value) break;
      }
      for(const all of enemies) {
        if(all.health.value === 50) break;
      }
      expect(weak.count(({ health }) => health.value < value)).toBeLessThan(3);
      expect(outer.health.value).toBe(value);
      seen.push(value);
    }
    expect(seen).toEqual([10, 20, 5]);

    for(const row of enemies) {
      const value = row.health.value;
      expect(ids(weak).length).toBe(3);
      expect(row.health.value).toBe(value);
    }
    expect(nextSelection()).toBe(before);
  });

  it("releases its selection and frame on every way out", () => {
    const { enemies } = createEnemies();
    const weak = enemies.where(({ health }) => below(health.value, 25));
    ids(weak);
    for(const _ of weak) {
      ids(weak);
      break;
    }
    const before = nextSelection();
    const frames = freeFrames(enemies);

    function expectReleased(): void {
      expect(nextSelection()).toBe(before);
      expect(freeFrames(enemies)).toBe(frames);
    }

    for(const _ of weak) break;
    expectReleased();

    expect(() => {
      for(const _ of weak) {
        for(const inner of weak) {
          if(inner.health.value < 15) throw new Error("abort");
        }
      }
    }).toThrow("abort");
    expectReleased();

    expect(() => weak.find(() => { throw new Error("condition"); })).toThrow("condition");
    expect(() => weak.count(() => { throw new Error("condition"); })).toThrow("condition");
    expectReleased();

    // A kernel that fails on the second archetype, part way through a loop
    let fail = false;
    const flaky = defineFilter((_selected: Uint32Array, count: number, values: Float32Column) => {
      if(fail && valueAt(values, 0) === 50) throw new Error("kernel");
      return count;
    });
    const view = enemies.where(({ health }) => flaky(health.value));
    fail = true;
    for(const traverse of [
      () => { for(const _ of view); },
      () => view.count(),
      () => view.entities(),
      () => view.find(() => false),
      () => [...view.pairs()],
      () => view.single()
    ]) {
      expect(traverse).toThrow();
      expectReleased();
    }
    fail = false;
    expect(view.count()).toBe(5);

    // Using a finished iterator again must not touch what another traversal has borrowed
    const iterator = weak[Symbol.iterator]();
    iterator.next();
    iterator.return!();
    expect(iterator.next().done).toBe(true);
    iterator.return!();
    expectReleased();
    const exhausted = weak[Symbol.iterator]();
    while(!exhausted.next().done);
    expect(exhausted.next().done).toBe(true);
    expectReleased();
  });

  it("filters u32, i32, handle and entityRef columns", () => {
    const Stats = Component.Struct("WhereStats", { team: u32(0), score: i32(0), icon: handle(), owner: entityRef() });
    const world = new World();
    const owner = world.spawn();
    const match = world.spawn(Stats({ team: 2, score: -5, owner }));
    world.spawn(Stats({ team: 1, score: 5 }));
    const seen: string[] = [];
    const inspect = defineFilter((_selected: Uint32Array, count: number, values: Float64Column) => {
      seen.push(values.data[Symbol.toStringTag]);
      return count;
    });
    const isValue = defineFilter((selected: Uint32Array, count: number, values: Int32Column, wanted: number) => {
      let kept = 0;
      for(let i = 0; i < count; i++) {
        if(values.data[selected[i]!] === wanted) selected[kept++] = selected[i]!;
      }
      return kept;
    });
    const stats = world.query(query({ stats: Stats }));
    expect(ids(stats.where(({ stats }) => isValue(stats.score, -5)))).toEqual([match]);
    stats.where(({ stats }) => {
      expect([stats.team.element, stats.score.element, stats.icon.element, stats.owner.element])
        .toEqual(["u32", "i32", "u32", "f64"]);
      expect(stats.owner.name).toBe("stats.owner");
      return inspect(stats.owner);
    }).count();
    expect(seen).toEqual(["Float64Array"]);
  });

  it("works inside a system, against the system's change baseline", () => {
    const seen: number[][] = [];
    const game = createGame({ mode: "test" })
      .addSystem(Update, system({ q: query({ health: Health }).where(changed(Health)) }, ({ q }) => {
        seen.push(ids(q.where(({ health }) => below(health.value, 25))));
      }))
      .start();
    const low = game.world.spawn(Health({ value: 10 }));
    game.world.spawn(Health({ value: 90 }));

    game.frame(0.01);
    game.frame(0.01);

    expect(seen).toEqual([[low], []]);
  });
});

describe("query where() composite columns", () => {
  const Shapes = Component.Struct("WhereShapes", {
    pad: f32(0),
    two: vec2(),
    three: vec3(),
    four: vec4(),
    turn: quat(),
    tint: color(),
    matrix: mat4()
  });

  type Read = (row: any) => number;
  type Pick_ = (columns: any) => ColumnRef<"f32">;

  /** Every filterable component: how to pick it, how a row reads it, and where it is stored. */
  const lanes: Array<[name: string, pick: Pick_, read: Read, offset: number, stride: number]> = [];
  for(const [field, components] of [["two", "xy"], ["three", "xyz"], ["four", "xyzw"], ["turn", "xyzw"], ["tint", "rgba"]] as const) {
    [...components].forEach((c, offset) => {
      lanes.push([`shapes.${field}.${c}`, shapes => shapes[field][c], row => row.shapes[field][c], offset, components.length]);
    });
  }
  [..."xyz"].forEach((c, i) => {
    lanes.push([
      `shapes.matrix.translation.${c}`,
      shapes => shapes.matrix.translation[c],
      row => row.shapes.matrix.at(12 + i),
      12 + i,
      16
    ]);
  });

  /** Three archetypes, each component holding a value no other component of any row has. */
  function createShapes() {
    const world = new World();
    let next = 0;
    function value(): number {
      return next = (next + 37) % 101;
    }
    for(let i = 0; i < 9; i++) {
      const extra = [[], [Enemy], [Enemy, Elite]][i % 3]!;
      world.spawn(Shapes(), ...extra);
    }
    const source = world.query(query({ shapes: mut(Shapes) }));
    for(const { shapes } of source) {
      shapes.pad = value();
      shapes.two.set(value(), value());
      shapes.three.set(value(), value(), value());
      shapes.four.set(value(), value(), value(), value());
      shapes.turn.set(value(), value(), value(), value());
      shapes.tint.set(value(), value(), value(), value());
      for(let e = 0; e < 16; e++) shapes.matrix.set(e, value());
    }
    return { world, source };
  }

  it("describes each component by offset and stride", () => {
    const { source } = createShapes();
    source.where(({ shapes }) => {
      for(const [name, pick, , offset, stride] of lanes) {
        const ref = pick(shapes);
        expect([ref.name, ref.element, ref.offset, ref.stride]).toEqual([name, "f32", offset, stride]);
      }
      expect(Object.keys(shapes.matrix)).toEqual(["translation"]);
      expect(Object.keys(shapes.matrix.translation)).toEqual(["x", "y", "z"]);
      return below(shapes.pad, 0);
    });
  });

  it("filters each component like a condition on the row", () => {
    const { source } = createShapes();
    for(const [name, pick, read] of lanes) {
      const view = source.where(({ shapes }) => below(pick(shapes), 50));
      const expected: number[] = [];
      for(const row of source) {
        if(read(row) < 50) expected.push(row.$entity);
      }
      expect(expected.length, name).toBeGreaterThan(0);
      expect(expected.length, name).toBeLessThan(9);
      expect(ids(view), name).toEqual(expected);
      expect(view.count(), name).toBe(expected.length);
      for(const entity of source.entities()) {
        expect(view.get(entity) !== undefined, name).toBe(expected.includes(entity));
      }
    }
  });

  it("combines components with scalars, and skips entities lacking an optional composite", () => {
    const { world, source } = createShapes();
    const bare = world.spawn(Enemy);
    const loose = world.query(query({ shapes: optional(Shapes), enemy: optional(Enemy) }));
    const view = loose
      .where(({ shapes }) => [below(shapes.three.z, 60), above(shapes.pad, 20)])
      .where(({ shapes }) => above(shapes.matrix.translation.y, 30));
    const expected: number[] = [];
    for(const row of source) {
      const { shapes } = row;
      if(shapes.three.z < 60 && shapes.pad > 20 && shapes.matrix.at(13) > 30) expected.push(row.$entity);
    }
    expect(expected.length).toBeGreaterThan(0);
    expect(ids(view)).toEqual(expected);
    expect(view.get(bare)).toBeUndefined();
  });

  it("marks changed only what is written through the rows", () => {
    const { world, source } = createShapes();
    const changedShapes = world.query(query({ shapes: Shapes }).where(changed(Shapes)));
    changedShapes._setLastRunTick(world.changeTick);
    world.advanceTick();
    const view = source.where(({ shapes }) => below(shapes.two.y, 50));
    expect(view.count()).toBeGreaterThan(0);
    for(const _ of view);
    expect(changedShapes.count()).toBe(0);
    view.first()!.shapes.two.x = 1;
    expect(changedShapes.count()).toBe(1);
  });
});

describe("query where() errors", () => {
  const Body = Component.Struct("WhereBody", {
    position: vec3(0, 0, 0),
    active: bool(true),
    label: managed(() => "none"),
    speed: f32(0)
  });

  function setup() {
    const world = new World();
    world.spawn(Health(), Body(), Enemy);
    return { world, source: world.query(query({ health: Health, body: Body, enemy: Enemy })) };
  }

  it("explains how to write a row condition instead of comparing a column", () => {
    const { source } = setup();
    const guidance = /"health\.value" is a whole column.*if in a for\.\.\.of loop, find\(condition\) or count\(condition\)/;
    for(const build of [
      // Parenthesised, or `<` and `>` in neighbouring entries parse as type arguments
      (health: { value: any }) => (health.value < 25),
      (health: { value: any }) => (health.value >= 25),
      (health: { value: any }) => health.value + 1,
      (health: { value: any }) => health.value * 2,
      (health: { value: any }) => Number(health.value),
      (health: { value: any }) => Math.abs(health.value)
    ]) {
      expect(() => source.where(({ health }) => build(health) as never)).toThrow(TypeError);
      expect(() => source.where(({ health }) => build(health) as never)).toThrow(guidance);
    }
    source.where(({ health }) => {
      expect(String(health.value)).toBe("column health.value");
      return below(health.value, 1);
    });
  });

  it("rejects callback results that are not filters", () => {
    const { source } = setup();
    for(const value of [true, false, undefined, null, 1, "health", {}]) {
      expect(() => source.where(() => value as never)).toThrow(/must return filters.*find\(condition\) or count\(condition\)/);
    }
    expect(() => source.where(({ health }) => health.value as never)).toThrow(/must return filters/);
    expect(() => source.where(({ health }) => [below(health.value, 1), true] as never)).toThrow(/not boolean/);
    expect(() => source.where(() => [] as never)).toThrow(/empty array/);
    for(const argument of [undefined, null, true, Enemy, Health, not(Enemy)]) {
      expect(() => source.where(argument as never)).toThrow(/takes a callback.*query\(\.\.\.\)\.where/);
    }
  });

  it("rejects references from another query", () => {
    const { world, source } = setup();
    const other = world.query(query({ health: Health }));
    let foreign!: ColumnRef<"f32">;
    let filter!: FilterDescriptor;
    other.where(({ health }) => {
      foreign = health.value;
      return filter = below(health.value, 1);
    });
    const message = /column "health\.value" does not belong to this query/;
    expect(() => source.where(() => below(foreign, 1))).toThrow(message);
    expect(() => source.where(() => filter)).toThrow(message);
    expect(() => source.where(() => below(columnRef("f32", "health.value"), 1))).toThrow(message);
    expect(() => source.where(({ health }) => [below(health.value, 1), filter])).toThrow(message);

    // The query that made it, and its views, accept it
    expect(other.where(() => filter).count()).toBe(0);
    expect(other.where(() => filter).where(() => below(foreign, 1)).count()).toBe(0);
  });

  it("names fields that cannot be filtered", () => {
    const { source } = setup();
    const access: Array<[(body: any) => unknown, RegExp]> = [
      [body => body.active, /"body\.active": bool fields/],
      [body => body.label, /"body\.label": managed fields/]
    ];
    for(const [read, message] of access) {
      expect(() => source.where(({ body }) => read(body) as never)).toThrow(message);
    }
    // Reading the other fields of the same component is fine
    expect(source.where(({ body }) => below(body.speed, 1)).count()).toBe(1);
  });

  it("explains that a composite field is a group of columns", () => {
    const { source } = setup();
    for(const build of [
      (body: any) => lessThan(body.position, 1),
      (body: any) => below(body.position, 1),
      (body: any) => body.position < 5,
      (body: any) => body.position + 1
    ]) {
      expect(() => source.where(({ body }) => build(body) as never))
        .toThrow(/"body\.position" is a group of columns, not a column\. Use one of them, such as body\.position\.x\./);
    }
    expect(() => source.where(({ body }) => ((body.position.x as any) < 5) as never))
      .toThrow(/"body\.position\.x" is a whole column, not a row value/);
    source.where(({ health, body }) => {
      expect(String(body.position)).toBe("columns body.position");
      expect(String(body.position.x)).toBe("column body.position.x");
      return below(health.value, 1);
    });
  });

  it("has no chunks() on a view", () => {
    const { source } = setup();
    const view = source.where(({ health }) => below(health.value, 1000));
    expect(() => (view as unknown as typeof source).chunks()).toThrow(/not available on a where\(\) view/);
  });
});

// Checked by `bun run typecheck`; never called.
export function whereTypeTests(world: World): void {
  const Body = Component.Struct("TypedBody", {
    position: vec3(0, 0, 0),
    active: bool(true),
    label: managed(() => "none"),
    speed: f32(0),
    team: u32(0)
  });
  const source = world.query(query({ health: mut(Health), body: Body, armor: optional(mut(Armor)), enemy: Enemy }));
  const center = { x: 0, y: 0 };

  const weak = source.where(({ health }) => lessThan(health.value, 25));
  for(const { health, armor } of weak) {
    health.value = 1;
    if(armor) armor.value = 1;
  }
  weak.where(({ body, armor }) => [withinCircle(body.speed, armor.value, center, 10), lessThan(armor.value, 1)])
    .where(({ health }) => lessThan(health.value, 1))
    .find(row => row.body.label === "none");
  const narrowed: QueryView<typeof source.descriptor.shape> = weak;
  const unnarrowed: QueryView<typeof source.descriptor.shape> = source;
  narrowed.count(({ health }) => health.value < 1);
  unnarrowed.count();

  // @ts-expect-error a column is not a row value
  source.where(({ health }) => health.value < 25);
  // @ts-expect-error a filter callback returns filters, not booleans
  source.where(() => true);
  // @ts-expect-error something must be returned
  source.where(({ health }) => { lessThan(health.value, 1); });
  // @ts-expect-error the array must not be empty
  source.where(() => []);
  // @ts-expect-error component filters go on the descriptor
  source.where(Enemy);
  // @ts-expect-error tags have no columns
  source.where(({ enemy }) => lessThan(enemy, 1));
  // @ts-expect-error undeclared field
  source.where(({ velocity }) => lessThan(velocity.x, 1));
  source.where(({ body }) => lessThan(body.position.z, 1));
  // @ts-expect-error a composite is a group of columns, not a column
  source.where(({ body }) => lessThan(body.position, 1));
  // @ts-expect-error a vec3 has no w
  source.where(({ body }) => lessThan(body.position.w, 1));
  // @ts-expect-error bool fields cannot be filtered
  source.where(({ body }) => lessThan(body.active, 1));
  // @ts-expect-error managed fields cannot be filtered
  source.where(({ body }) => lessThan(body.label, 1));
  source.where(({ body }) => lessThan(body.team, 1));
  // @ts-expect-error spatial filters only read f32 columns
  source.where(({ body }) => withinCircle(body.team, body.speed, center, 1));
  // @ts-expect-error views have no chunks()
  weak.chunks();
  // @ts-expect-error views have no chunks()
  source.where(({ health }) => lessThan(health.value, 1)).where(({ health }) => lessThan(health.value, 1)).chunks();
  // @ts-expect-error read-only terms stay read-only in a view
  for(const row of weak) row.body.speed = 1;
}

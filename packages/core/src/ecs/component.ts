import type { Entity } from "./entity.ts";
import {
  ColorView,
  Mat4View,
  QuatView,
  Vec2View,
  Vec3View,
  Vec4View,
  type ChangeTickSource,
  type ColumnStorage,
  type CursorRowRef,
  type FieldDescriptor,
  type ReadonlyFieldValue,
  type TypedArray,
  type WriteHook
} from "./fields.ts";
import type { MUTABLE_TYPE } from "./resource.ts";

export type ComponentSchema = Record<string, FieldDescriptor<any, any>>;

export type ComponentView<S extends ComponentSchema> = {
  [K in keyof S]: S[K] extends FieldDescriptor<infer V, any> ? V : never
};

export type ReadonlyComponentView<S extends ComponentSchema, W = ComponentView<S>> = {
  readonly [K in keyof S]: S[K] extends FieldDescriptor<infer V, any> ? ReadonlyFieldValue<V> : never
} & {
  readonly [MUTABLE_TYPE]?: W
};

export type ComponentInit<S extends ComponentSchema> = {
  [K in keyof S]?: S[K] extends FieldDescriptor<any, infer I> ? I : never
};

export interface ComponentOptions {
  readonly requires?: ReadonlyArray<() => ComponentInput>
}

export interface StructComponentDef<S extends ComponentSchema = ComponentSchema> {
  (init?: ComponentInit<S>): StructComponentInstance<S>,
  readonly __kind: "struct",
  readonly id: number,
  readonly name: string,
  readonly schema: S,
  readonly mutableViewMethods?: object,
  readonly fieldNames: readonly string[],
  /** The `managed` ones among `fieldNames`. */
  readonly managedFieldNames: readonly string[],
  readonly requires: ReadonlyArray<() => ComponentInput>,
  /** @internal */
  _trackRevision?: boolean
}

export interface StructComponentInstance<S extends ComponentSchema = ComponentSchema> {
  readonly __kind: "struct-instance",
  readonly component: StructComponentDef<S>,
  readonly init: ComponentInit<S> | undefined
}

export interface TagComponentDef {
  (): TagComponentInstance,
  readonly __kind: "tag",
  readonly id: number,
  readonly name: string,
  readonly requires: ReadonlyArray<() => ComponentInput>
}

export interface TagComponentInstance {
  readonly __kind: "tag-instance",
  readonly component: TagComponentDef
}

export interface RelationOptions {
  readonly acyclic?: boolean,
  readonly onTargetDespawn?: "cascade" | "remove",
  readonly exclusive?: boolean
}

export interface RelationDef {
  (target: Entity): RelationInstance,
  readonly __kind: "relation",
  readonly id: number,
  readonly name: string,
  readonly acyclic: boolean,
  readonly onTargetDespawn: "cascade" | "remove",
  readonly exclusive: boolean
}

export interface RelationInstance {
  readonly __kind: "relation-instance",
  readonly relation: RelationDef,
  readonly target: Entity
}

export type AnyComponentDef = StructComponentDef<any> | TagComponentDef;
export type ComponentInput =
  | StructComponentInstance<any>
  | TagComponentInstance
  | TagComponentDef
  | RelationInstance;

export type Spawnable = ComponentInput | readonly Spawnable[];
export type ComponentBundle = readonly Spawnable[];

export type ViewOf<C> =
  C extends StructComponentDef<infer S>
    ? ComponentView<S> & (C extends { mutableViewMethods: infer M } ? M : unknown)
    : C extends TagComponentDef
      ? true
      : never;

export type ReadonlyViewOf<C> =
  C extends StructComponentDef<infer S>
    ? ReadonlyComponentView<S, ViewOf<C>>
    : C extends TagComponentDef
      ? true
      : never;

let nextComponentId = 1;

function defineStruct<S extends ComponentSchema>(
  name: string,
  schema: S,
  options?: ComponentOptions
): StructComponentDef<S> {
  const id = nextComponentId++;
  const fieldNames = Object.keys(schema);
  const requires = options?.requires ?? [];

  const factory = function createComponentInstance(init?: ComponentInit<S>): StructComponentInstance<S> {
    return {
      __kind: "struct-instance",
      component: def,
      init
    };
  } as StructComponentDef<S>;

  Object.defineProperty(factory, "name", { value: name, configurable: true });
  const def = Object.assign(factory, {
    __kind: "struct" as const,
    id,
    schema,
    fieldNames,
    managedFieldNames: fieldNames.filter(field => schema[field]!.kind === "managed"),
    requires
  }) as StructComponentDef<S>;

  return def;
}

function defineTag(
  name: string,
  options?: { readonly requires?: ReadonlyArray<() => ComponentInput> }
): TagComponentDef {
  const id = nextComponentId++;
  const requires = options?.requires ?? [];

  const factory = function createTagInstance(): TagComponentInstance {
    return {
      __kind: "tag-instance",
      component: def
    };
  } as TagComponentDef;

  Object.defineProperty(factory, "name", { value: name, configurable: true });
  const def = Object.assign(factory, {
    __kind: "tag" as const,
    id,
    requires
  }) as TagComponentDef;

  return def;
}

function defineRelation(name: string, options?: RelationOptions): RelationDef {
  const id = nextComponentId++;
  const acyclic = options?.acyclic ?? (options?.onTargetDespawn === "cascade");
  const onTargetDespawn = options?.onTargetDespawn ?? "remove";
  const exclusive = options?.exclusive ?? false;

  const factory = function createRelationInstance(target: Entity): RelationInstance {
    return {
      __kind: "relation-instance",
      relation: def,
      target
    };
  } as RelationDef;

  Object.defineProperty(factory, "name", { value: name, configurable: true });
  const def = Object.assign(factory, {
    __kind: "relation" as const,
    id,
    acyclic,
    onTargetDespawn,
    exclusive
  }) as RelationDef;

  return def;
}

export const Component = {
  Struct: defineStruct,
  Tag: defineTag,
  Relation: defineRelation
} as const;

const PACKED_FIELD_KINDS = new Set(["vec2", "vec3", "vec4", "quat", "mat4", "color"]);

/**
 * Enables per-archetype revision bumping on mutable cursor-row writes for a component.
 * @internal
 */
export function enableComponentRevisionTracking(def: StructComponentDef<any>): void {
  for(const fieldName of def.fieldNames) {
    const kind = def.schema[fieldName]!.kind;
    if(PACKED_FIELD_KINDS.has(kind)) {
      throw new Error(
        `Cannot enable revision tracking on component "${def.name}": field "${fieldName}" has packed view kind "${kind}" which does not track revisions.`
      );
    }
  }
  def._trackRevision = true;
}

export interface BoundCursorView {
  readonly view: Record<string, unknown>,
  bindArchetype(
    columns: Record<string, ColumnStorage>,
    changedTicks: Uint32Array | null,
    revs?: Uint32Array | null,
    revSlot?: number
  ): void
}

const VEC2_PROPS = ["x", "y"] as const;
const VEC3_PROPS = ["x", "y", "z"] as const;
const VEC4_PROPS = ["x", "y", "z", "w"] as const;
const COLOR_PROPS = ["r", "g", "b", "a"] as const;

function attachPackedAccessors(
  view: object,
  stride: number,
  props: readonly string[],
  mutable: boolean,
  state: CursorRowRef,
  tickSource: ChangeTickSource,
  throwReadOnly: () => never
): (buf: Float32Array, ticks: Uint32Array | null) => void {
  let buf!: Float32Array;
  let ticks: Uint32Array | null = null;

  for(let lane = 0; lane < props.length; lane++) {
    const prop = props[lane]!;
    if(lane === 0) {
      Object.defineProperty(view, prop, {
        enumerable: true,
        get() {
          return buf[state.row * stride]!;
        },
        set: mutable
          ? (val: number) => {
            const r = state.row;
            buf[r * stride] = val;
            ticks![r] = tickSource._changeTick;
          }
          : throwReadOnly
      });
    } else {
      const offset = lane;
      Object.defineProperty(view, prop, {
        enumerable: true,
        get() {
          return buf[state.row * stride + offset]!;
        },
        set: mutable
          ? (val: number) => {
            const r = state.row;
            buf[r * stride + offset] = val;
            ticks![r] = tickSource._changeTick;
          }
          : throwReadOnly
      });
    }
  }

  return (nextBuf, nextTicks) => {
    buf = nextBuf;
    ticks = nextTicks;
  };
}

/**
 * Creates a reusable zero-allocation cursor view bound to a shared `CursorRowRef`.
 * Columns and change-tracking buffers are resolved once per archetype via `bindArchetype()`;
 * advancing rows only updates `state.row`.
 */
export function createCursorView(
  def: StructComponentDef<any>,
  mutable: boolean,
  state: CursorRowRef,
  tickSource: ChangeTickSource
): BoundCursorView {
  let ticks: Uint32Array | null = null;
  let revs: Uint32Array | null = null;
  let revSlot = 0;
  const trackRevision = mutable && Boolean(def._trackRevision);
  const readOnly = !mutable;
  function throwReadOnly(): never {
    throw new Error(`Cannot mutate read-only component "${def.name}". Wrap it in mut(${def.name}) in your query.`);
  }

  const view: Record<string, unknown> = mutable && def.mutableViewMethods ? Object.create(def.mutableViewMethods) : {};
  const fieldBinders: Array<(columns: Record<string, ColumnStorage>, changedTicks: Uint32Array | null) => void> = [];

  for(const fieldName of def.fieldNames) {
    const field = def.schema[fieldName]!;
    switch(field.kind) {
      case "vec2": {
        const v = new Vec2View();
        v._attachCursor(state, tickSource, readOnly);
        const bindPacked = attachPackedAccessors(v, 2, VEC2_PROPS, mutable, state, tickSource, throwReadOnly);
        view[fieldName] = v;
        fieldBinders.push((cols, changedTicks) => {
          const buf = cols[fieldName] as Float32Array;
          v._bindArchetype(buf, changedTicks);
          bindPacked(buf, changedTicks);
        });
        break;
      }
      case "vec3": {
        const v = new Vec3View();
        v._attachCursor(state, tickSource, readOnly);
        const bindPacked = attachPackedAccessors(v, 3, VEC3_PROPS, mutable, state, tickSource, throwReadOnly);
        view[fieldName] = v;
        fieldBinders.push((cols, changedTicks) => {
          const buf = cols[fieldName] as Float32Array;
          v._bindArchetype(buf, changedTicks);
          bindPacked(buf, changedTicks);
        });
        break;
      }
      case "vec4": {
        const v = new Vec4View();
        v._attachCursor(state, tickSource, readOnly);
        const bindPacked = attachPackedAccessors(v, 4, VEC4_PROPS, mutable, state, tickSource, throwReadOnly);
        view[fieldName] = v;
        fieldBinders.push((cols, changedTicks) => {
          const buf = cols[fieldName] as Float32Array;
          v._bindArchetype(buf, changedTicks);
          bindPacked(buf, changedTicks);
        });
        break;
      }
      case "quat": {
        const v = new QuatView();
        v._attachCursor(state, tickSource, readOnly);
        const bindPacked = attachPackedAccessors(v, 4, VEC4_PROPS, mutable, state, tickSource, throwReadOnly);
        view[fieldName] = v;
        fieldBinders.push((cols, changedTicks) => {
          const buf = cols[fieldName] as Float32Array;
          v._bindArchetype(buf, changedTicks);
          bindPacked(buf, changedTicks);
        });
        break;
      }
      case "mat4": {
        const v = new Mat4View();
        v._attachCursor(state, tickSource, readOnly);
        view[fieldName] = v;
        fieldBinders.push((cols, changedTicks) => {
          v._bindArchetype(cols[fieldName] as Float32Array, changedTicks);
        });
        break;
      }
      case "color": {
        const v = new ColorView();
        v._attachCursor(state, tickSource, readOnly);
        const bindPacked = attachPackedAccessors(v, 4, COLOR_PROPS, mutable, state, tickSource, throwReadOnly);
        view[fieldName] = v;
        fieldBinders.push((cols, changedTicks) => {
          const buf = cols[fieldName] as Float32Array;
          v._bindArchetype(buf, changedTicks);
          bindPacked(buf, changedTicks);
        });
        break;
      }
      case "bool": {
        let col!: Uint8Array;
        fieldBinders.push(cols => {
          col = cols[fieldName] as Uint8Array;
        });
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            return col[state.row] !== 0;
          },
          set: mutable
            ? trackRevision
              ? (val: boolean) => {
                const r = state.row;
                col[r] = val ? 1 : 0;
                ticks![r] = tickSource._changeTick;
                revs![revSlot] = (revs![revSlot]! + 1) >>> 0;
              }
              : (val: boolean) => {
                const r = state.row;
                col[r] = val ? 1 : 0;
                ticks![r] = tickSource._changeTick;
              }
            : throwReadOnly
        });
        break;
      }
      case "managed": {
        let col!: unknown[];
        fieldBinders.push(cols => {
          col = cols[fieldName] as unknown[];
        });
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            return col[state.row];
          },
          set: mutable
            ? trackRevision
              ? (val: unknown) => {
                const r = state.row;
                col[r] = val;
                ticks![r] = tickSource._changeTick;
                revs![revSlot] = (revs![revSlot]! + 1) >>> 0;
              }
              : (val: unknown) => {
                const r = state.row;
                col[r] = val;
                ticks![r] = tickSource._changeTick;
              }
            : throwReadOnly
        });
        break;
      }
      default: {
        let col!: TypedArray;
        fieldBinders.push(cols => {
          col = cols[fieldName] as TypedArray;
        });
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            return col[state.row];
          },
          set: mutable
            ? trackRevision
              ? (val: number) => {
                const r = state.row;
                col[r] = val;
                ticks![r] = tickSource._changeTick;
                revs![revSlot] = (revs![revSlot]! + 1) >>> 0;
              }
              : (val: number) => {
                const r = state.row;
                col[r] = val;
                ticks![r] = tickSource._changeTick;
              }
            : throwReadOnly
        });
        break;
      }
    }
  }

  return {
    view,
    bindArchetype(columns, changedTicks, nextRevs = null, nextRevSlot = 0) {
      ticks = changedTicks;
      if(trackRevision) {
        revs = nextRevs;
        revSlot = nextRevSlot;
      }
      for(let i = 0; i < fieldBinders.length; i++) {
        fieldBinders[i]!(columns, changedTicks);
      }
    }
  };
}

export interface EntityComponentLookup {
  readonly cols: Record<string, ColumnStorage>,
  readonly row: number,
  readonly onWrite: WriteHook
}

/**
 * Creates a live entity-bound view for `world.get()` / fiber `ctx.require()`.
 * Remains valid even if the entity migrates archetypes (e.g. via `ctx.hold(Tag)`).
 */
export function createEntityCursorView(
  def: StructComponentDef<any>,
  lookup: () => EntityComponentLookup | undefined
): Record<string, unknown> {
  const view: Record<string, unknown> = def.mutableViewMethods ? Object.create(def.mutableViewMethods) : {};

  function requireLocation(): EntityComponentLookup {
    const loc = lookup();
    if(!loc) {
      throw new Error(`Entity no longer has component "${def.name}" or was despawned`);
    }
    return loc;
  }

  for(const fieldName of def.fieldNames) {
    const field = def.schema[fieldName]!;
    switch(field.kind) {
      case "vec2": {
        const v = new Vec2View();
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            const loc = requireLocation();
            v._bind(loc.cols[fieldName] as Float32Array, loc.row, loc.onWrite);
            return v;
          }
        });
        break;
      }
      case "vec3": {
        const v = new Vec3View();
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            const loc = requireLocation();
            v._bind(loc.cols[fieldName] as Float32Array, loc.row, loc.onWrite);
            return v;
          }
        });
        break;
      }
      case "vec4": {
        const v = new Vec4View();
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            const loc = requireLocation();
            v._bind(loc.cols[fieldName] as Float32Array, loc.row, loc.onWrite);
            return v;
          }
        });
        break;
      }
      case "quat": {
        const v = new QuatView();
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            const loc = requireLocation();
            v._bind(loc.cols[fieldName] as Float32Array, loc.row, loc.onWrite);
            return v;
          }
        });
        break;
      }
      case "mat4": {
        const v = new Mat4View();
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            const loc = requireLocation();
            v._bind(loc.cols[fieldName] as Float32Array, loc.row, loc.onWrite);
            return v;
          }
        });
        break;
      }
      case "color": {
        const v = new ColorView();
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            const loc = requireLocation();
            v._bind(loc.cols[fieldName] as Float32Array, loc.row, loc.onWrite);
            return v;
          }
        });
        break;
      }
      case "bool": {
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            const loc = requireLocation();
            return (loc.cols[fieldName] as Uint8Array)[loc.row] !== 0;
          },
          set(val: boolean) {
            const loc = requireLocation();
            (loc.cols[fieldName] as Uint8Array)[loc.row] = val ? 1 : 0;
            loc.onWrite();
          }
        });
        break;
      }
      case "managed": {
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            const loc = requireLocation();
            return (loc.cols[fieldName] as unknown[])[loc.row];
          },
          set(val: unknown) {
            const loc = requireLocation();
            (loc.cols[fieldName] as unknown[])[loc.row] = val;
            loc.onWrite();
          }
        });
        break;
      }
      default: {
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            const loc = requireLocation();
            return (loc.cols[fieldName] as TypedArray)[loc.row];
          },
          set(val: number) {
            const loc = requireLocation();
            (loc.cols[fieldName] as TypedArray)[loc.row] = val;
            loc.onWrite();
          }
        });
        break;
      }
    }
  }

  return view;
}

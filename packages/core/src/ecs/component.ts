import type { Entity } from "./entity.ts";
import {
  ColorView,
  Mat4View,
  QuatView,
  Vec2View,
  Vec3View,
  Vec4View,
  type ColumnStorage,
  type FieldDescriptor,
  type ReadonlyFieldValue,
  type TypedArray,
  type WriteHook
} from "./fields.ts";

export type ComponentSchema = Record<string, FieldDescriptor<any, any>>;

export type ComponentView<S extends ComponentSchema> = {
  [K in keyof S]: S[K] extends FieldDescriptor<infer V, any> ? V : never
};

export type ReadonlyComponentView<S extends ComponentSchema> = {
  readonly [K in keyof S]: S[K] extends FieldDescriptor<infer V, any> ? ReadonlyFieldValue<V> : never
};

export type ComponentInit<S extends ComponentSchema> = {
  [K in keyof S]?: S[K] extends FieldDescriptor<any, infer I> ? I : never
};

export type ComponentMethods<S extends ComponentSchema> = Record<string, (this: ComponentView<S>, ...args: any[]) => any>;

export interface ComponentOptions<
  S extends ComponentSchema = ComponentSchema,
  M = Record<never, never>
> {
  readonly requires?: ReadonlyArray<() => ComponentInput>,
  readonly methods?: M & ThisType<ComponentView<S>>
}

export interface StructComponentDef<
  S extends ComponentSchema = ComponentSchema,
  M = Record<never, never>
> {
  (init?: ComponentInit<S>): StructComponentInstance<S, M>,
  readonly __kind: "struct",
  readonly id: number,
  readonly name: string,
  readonly schema: S,
  readonly fieldNames: readonly string[],
  readonly requires: ReadonlyArray<() => ComponentInput>,
  readonly methods: M | undefined
}

export interface StructComponentInstance<
  S extends ComponentSchema = ComponentSchema,
  M = Record<never, never>
> {
  readonly __kind: "struct-instance",
  readonly component: StructComponentDef<S, M>,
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
  readonly onTargetDespawn?: "cascade" | "remove"
}

export interface RelationDef {
  (target: Entity): RelationInstance,
  readonly __kind: "relation",
  readonly id: number,
  readonly name: string,
  readonly onTargetDespawn: "cascade" | "remove"
}

export interface RelationInstance {
  readonly __kind: "relation-instance",
  readonly relation: RelationDef,
  readonly target: Entity
}

export type AnyComponentDef = StructComponentDef<any, any> | TagComponentDef;
export type ComponentInput =
  | StructComponentInstance<any, any>
  | TagComponentInstance
  | TagComponentDef
  | RelationInstance;

export type Spawnable = ComponentInput | readonly Spawnable[];
export type ComponentBundle = readonly Spawnable[];

export function flattenSpawnables(items: readonly Spawnable[], out: ComponentInput[] = []): ComponentInput[] {
  for(let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if(Array.isArray(item)) {
      flattenSpawnables(item, out);
    } else {
      out.push(item as ComponentInput);
    }
  }
  return out;
}

export type ViewOf<C> =
  C extends StructComponentDef<infer S, infer M>
    ? [keyof M] extends [never]
      ? ComponentView<S>
      : ComponentView<S> & M
    : C extends TagComponentDef
      ? true
      : never;

export type ReadonlyViewOf<C> =
  C extends StructComponentDef<infer S, any>
    ? ReadonlyComponentView<S>
    : C extends TagComponentDef
      ? true
      : never;

let nextComponentId = 1;

function defineStruct<
  S extends ComponentSchema,
  M extends Record<string, (...args: any[]) => any> = Record<never, never>
>(
  name: string,
  schema: S,
  options?: ComponentOptions<S, M>
): StructComponentDef<S, M> {
  const id = nextComponentId++;
  const fieldNames = Object.keys(schema);
  const requires = options?.requires ?? [];
  const methods = options?.methods;

  const factory = function createComponentInstance(init?: ComponentInit<S>): StructComponentInstance<S, M> {
    return {
      __kind: "struct-instance",
      component: def,
      init
    };
  } as StructComponentDef<S, M>;

  Object.defineProperty(factory, "name", { value: name, configurable: true });
  const def = Object.assign(factory, {
    __kind: "struct" as const,
    id,
    schema,
    fieldNames,
    requires,
    methods
  }) as StructComponentDef<S, M>;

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
  const onTargetDespawn = options?.onTargetDespawn ?? "remove";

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
    onTargetDespawn
  }) as RelationDef;

  return def;
}

export const Component = {
  Struct: defineStruct,
  Tag: defineTag,
  Relation: defineRelation
} as const;

export interface BoundCursorView {
  readonly view: Record<string, unknown>,
  bind(columns: Record<string, ColumnStorage>, row: number, onWrite: WriteHook | null, readOnly?: boolean): void
}

/** Creates a single reusable zero-allocation cursor view object for a StructComponentDef. */
export function createCursorView(def: StructComponentDef<any, any>): BoundCursorView {
  let currentCols: Record<string, ColumnStorage> = {};
  let currentRow = 0;
  let currentOnWrite: WriteHook | null = null;
  let currentReadOnly = false;

  const view: Record<string, unknown> = {};
  const compositeBinders: Array<(cols: Record<string, ColumnStorage>, row: number, onWrite: WriteHook | null, readOnly: boolean) => void> = [];

  for(const fieldName of def.fieldNames) {
    const field = def.schema[fieldName]!;
    switch(field.kind) {
      case "vec2": {
        const v = new Vec2View();
        view[fieldName] = v;
        compositeBinders.push((cols, row, onWrite, readOnly) => {
          v._bind(cols[fieldName] as Float32Array, row * 2, onWrite, readOnly);
        });
        break;
      }
      case "vec3": {
        const v = new Vec3View();
        view[fieldName] = v;
        compositeBinders.push((cols, row, onWrite, readOnly) => {
          v._bind(cols[fieldName] as Float32Array, row * 3, onWrite, readOnly);
        });
        break;
      }
      case "vec4": {
        const v = new Vec4View();
        view[fieldName] = v;
        compositeBinders.push((cols, row, onWrite, readOnly) => {
          v._bind(cols[fieldName] as Float32Array, row * 4, onWrite, readOnly);
        });
        break;
      }
      case "quat": {
        const v = new QuatView();
        view[fieldName] = v;
        compositeBinders.push((cols, row, onWrite, readOnly) => {
          v._bind(cols[fieldName] as Float32Array, row * 4, onWrite, readOnly);
        });
        break;
      }
      case "mat4": {
        const v = new Mat4View();
        view[fieldName] = v;
        compositeBinders.push((cols, row, onWrite, readOnly) => {
          v._bind(cols[fieldName] as Float32Array, row * 16, onWrite, readOnly);
        });
        break;
      }
      case "color": {
        const v = new ColorView();
        view[fieldName] = v;
        compositeBinders.push((cols, row, onWrite, readOnly) => {
          v._bind(cols[fieldName] as Float32Array, row * 4, onWrite, readOnly);
        });
        break;
      }
      case "bool": {
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            return (currentCols[fieldName] as Uint8Array)[currentRow] !== 0;
          },
          set(val: boolean) {
            if(currentReadOnly) {
              throw new Error(`Cannot mutate read-only component "${def.name}". Wrap it in mut(${def.name}) in your query.`);
            }
            (currentCols[fieldName] as Uint8Array)[currentRow] = val ? 1 : 0;
            currentOnWrite?.();
          }
        });
        break;
      }
      case "managed": {
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            return (currentCols[fieldName] as unknown[])[currentRow];
          },
          set(val: unknown) {
            if(currentReadOnly) {
              throw new Error(`Cannot mutate read-only component "${def.name}". Wrap it in mut(${def.name}) in your query.`);
            }
            (currentCols[fieldName] as unknown[])[currentRow] = val;
            currentOnWrite?.();
          }
        });
        break;
      }
      default: {
        Object.defineProperty(view, fieldName, {
          enumerable: true,
          get() {
            return (currentCols[fieldName] as TypedArray)[currentRow];
          },
          set(val: number) {
            if(currentReadOnly) {
              throw new Error(`Cannot mutate read-only component "${def.name}". Wrap it in mut(${def.name}) in your query.`);
            }
            (currentCols[fieldName] as TypedArray)[currentRow] = val;
            currentOnWrite?.();
          }
        });
        break;
      }
    }
  }

  if(def.methods) {
    for(const [methodName, fn] of Object.entries(def.methods)) {
      Object.defineProperty(view, methodName, {
        value: fn,
        enumerable: false
      });
    }
  }

  return {
    view,
    bind(columns, row, onWrite, readOnly = false) {
      currentCols = columns;
      currentRow = row;
      currentOnWrite = onWrite;
      currentReadOnly = readOnly;
      for(let i = 0; i < compositeBinders.length; i++) {
        compositeBinders[i]!(columns, row, onWrite, readOnly);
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
  def: StructComponentDef<any, any>,
  lookup: () => EntityComponentLookup | undefined
): Record<string, unknown> {
  const view: Record<string, unknown> = {};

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
            v._bind(loc.cols[fieldName] as Float32Array, loc.row * 2, loc.onWrite);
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
            v._bind(loc.cols[fieldName] as Float32Array, loc.row * 3, loc.onWrite);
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
            v._bind(loc.cols[fieldName] as Float32Array, loc.row * 4, loc.onWrite);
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
            v._bind(loc.cols[fieldName] as Float32Array, loc.row * 4, loc.onWrite);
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
            v._bind(loc.cols[fieldName] as Float32Array, loc.row * 16, loc.onWrite);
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
            v._bind(loc.cols[fieldName] as Float32Array, loc.row * 4, loc.onWrite);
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

  if(def.methods) {
    for(const [methodName, fn] of Object.entries(def.methods)) {
      Object.defineProperty(view, methodName, {
        value: fn,
        enumerable: false
      });
    }
  }

  return view;
}

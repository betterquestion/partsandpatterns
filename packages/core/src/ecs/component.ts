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
  readonly requires: ReadonlyArray<() => ComponentInput>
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

export interface BoundCursorView {
  readonly view: Record<string, unknown>,
  bind(columns: Record<string, ColumnStorage>, row: number, onWrite: WriteHook | null, readOnly?: boolean): void
}

/** Creates a single reusable zero-allocation cursor view object for a StructComponentDef. */
export function createCursorView(def: StructComponentDef<any>, mutable: boolean): BoundCursorView {
  let currentCols: Record<string, ColumnStorage> = {};
  let currentRow = 0;
  let currentOnWrite: WriteHook | null = null;
  let currentReadOnly = false;

  const view: Record<string, unknown> = mutable && def.mutableViewMethods ? Object.create(def.mutableViewMethods) : {};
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

  return view;
}

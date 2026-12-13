import type { StructComponentDef, ViewOf } from "./component.ts";
import type { MUTABLE_TYPE, ResourceToken } from "./resource.ts";

export { entityGeneration, entityIndex, NULL_ENTITY, packEntity, type Entity } from "./entity.ts";
export {
  bool,
  color,
  ColorView,
  entityRef,
  f32,
  handle,
  i32,
  managed,
  mat4,
  Mat4View,
  quat,
  QuatView,
  u32,
  vec2,
  Vec2View,
  vec3,
  Vec3View,
  vec4,
  Vec4View,
  type ColumnStorage,
  type FieldDescriptor,
  type Handle,
  type ReadonlyColorView,
  type ReadonlyFieldValue,
  type ReadonlyMat4View,
  type ReadonlyQuatView,
  type ReadonlyVec2View,
  type ReadonlyVec3View,
  type ReadonlyVec4View,
  type TypedArray
} from "./fields.ts";
export {
  Component,
  type AnyComponentDef,
  type ComponentBundle,
  type ComponentInit,
  type ComponentInput,
  type ComponentOptions,
  type ComponentSchema,
  type ComponentView,
  type ReadonlyComponentView,
  type ReadonlyViewOf,
  type RelationDef,
  type RelationInstance,
  type RelationOptions,
  type Spawnable,
  type StructComponentDef,
  type StructComponentInstance,
  type TagComponentDef,
  type TagComponentInstance,
  type ViewOf
} from "./component.ts";
export {
  defineResource,
  isMutMarker,
  mut,
  type DefaultResourceToken,
  type ExclusiveReadonly,
  type MutMarker,
  type ResourceToken
} from "./resource.ts";

export type Mutable<T> =
  T extends ResourceToken<infer W, any>
    ? W
    : T extends StructComponentDef<any>
      ? ViewOf<T>
      : T extends { readonly [MUTABLE_TYPE]?: infer W }
        ? NonNullable<W>
        : { -readonly [K in keyof T]: T[K] };
export {
  and,
  changed,
  not,
  optional,
  or,
  Query,
  query,
  type AndFilter,
  type ChangedFilter,
  type NotFilter,
  type OptionalTerm,
  type OrFilter,
  type QueryChunk,
  type QueryDescriptor,
  type QueryFilter,
  type QueryRow,
  type QueryShape,
  type QueryTerm
} from "./query.ts";
export { Commands, CommandsParam, type CommandsToken } from "./commands.ts";
export {
  World,
  type ComponentRemoveListener,
  type RelationChangeKind,
  type RelationChangeListener
} from "./world.ts";

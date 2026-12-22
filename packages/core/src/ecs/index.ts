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
  type FieldColumnStorage,
  type FieldDescriptor,
  type Float32Column,
  type Float64Column,
  type Handle,
  type Int32Column,
  type ReadonlyBigInt64Array,
  type ReadonlyBigUint64Array,
  type ReadonlyColorView,
  type ReadonlyColumnStorage,
  type ReadonlyFieldColumnStorage,
  type ReadonlyFieldValue,
  type ReadonlyFloat32Array,
  type ReadonlyFloat64Array,
  type ReadonlyInt16Array,
  type ReadonlyInt32Array,
  type ReadonlyInt8Array,
  type ReadonlyMat4View,
  type ReadonlyQuatView,
  type ReadonlyTypedArray,
  type ReadonlyUint16Array,
  type ReadonlyUint32Array,
  type ReadonlyUint8Array,
  type ReadonlyVec2View,
  type ReadonlyVec3View,
  type ReadonlyVec4View,
  type TypedArray,
  type Uint32Column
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
  type ChunkComponentColumns,
  type ConditionRow,
  type FilterBuilder,
  type FilterColumnGroup,
  type FilterColumns,
  type NotFilter,
  type OptionalTerm,
  type OrFilter,
  type QueryChunk,
  type QueryChunkColumns,
  type QueryCondition,
  type QueryDescriptor,
  type QueryFilter,
  type QueryRow,
  type QueryShape,
  type QueryTerm,
  type QueryView,
  type ReadonlyChunkComponentColumns,
  type UnfilterableField
} from "./query.ts";
export { Commands, CommandsParam, type CommandsToken } from "./commands.ts";
export {
  World,
  type ComponentRemoveListener,
  type RelationChangeKind,
  type RelationChangeListener
} from "./world.ts";

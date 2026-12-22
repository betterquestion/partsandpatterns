# Native C Modules (ABI, Validation, Content Mapper & Targets)

Parts and Patterns lets game code import `.c` files directly from TypeScript for hot numeric loops over ECS SoA columns while keeping the embedded `quickjs-ng` host free of JIT requirements and runtime C compilation.

```c
#include <partsandpatterns.h>

PNP_EXPORT void integrate(PnpMutableFloat32View position, PnpFloat32View velocity, float dt) {
  if (position.length != velocity.length) {
    return;
  }
  for (uint32_t i = 0; i < position.length; i++) {
    position.data[i] += velocity.data[i] * dt;
  }
}
```

```ts
import { Component, f32, mut, query } from "partsandpatterns/ecs";
import { integrate } from "./integrate.c";

const Position = Component.Struct("Position", { x: f32(0) });
const Velocity = Component.Struct("Velocity", { x: f32(0) });

const movers = world.query(query({ pos: mut(Position), vel: Velocity }));
for (const chunk of movers.chunks()) {
  if (!chunk.columns.pos || !chunk.columns.vel) continue;
  integrate(chunk.columns.pos.x, chunk.columns.vel.x, dt);
}
```

---

## 1. Public C Header (`<partsandpatterns.h>`)

User `.c` modules include only `<partsandpatterns.h>` ([partsandpatterns.h](file:///home/jack/.t3/projects/tsdl/packages/native/include/partsandpatterns.h)). It depends only on `<stdbool.h>`, `<stddef.h>`, and `<stdint.h>` and is completely independent of QuickJS internals.

The internal ABI header `<partsandpatterns_c_abi.h>` ([partsandpatterns_c_abi.h](file:///home/jack/.t3/projects/tsdl/packages/native/include/partsandpatterns_c_abi.h)) defines `PNP_C_ABI_VERSION`, `PnpValueKind`, `PnpRawView`, `PnpRawColumn`, `PnpArg`, `PnpThunkFn`, `PnpExportDesc`, and the registry entrypoints used only by generated thunks and the native host.

### `PNP_EXPORT`

`PNP_EXPORT` marks functions to expose to TypeScript and emit into the module's thunk descriptor table:

- Expands to `extern "C"` when compiled as C++ (empty in C).
- Expands to `__declspec(dllexport)` on Windows or `__attribute__((visibility("default")))` on GCC/Clang when `PNP_BUILD_SHARED` is defined (empty for static builds).
- Cannot be combined with `static`.

### View Structs (20 Const & Mutable Views)

Every view struct has the same two-field layout: a typed pointer `data` and a `uint32_t length` element count. Read-only views carry `const` pointers and map to `partsandpatterns/ecs` `Readonly*Array` types; mutable views map to standard `TypedArray` types.

| Const C View | Const TS Type | Mutable C View | Mutable TS Type | Element Size |
| :--- | :--- | :--- | :--- | :--- |
| `PnpFloat32View` | `ReadonlyFloat32Array` | `PnpMutableFloat32View` | `Float32Array` | 4 bytes (`float`) |
| `PnpFloat64View` | `ReadonlyFloat64Array` | `PnpMutableFloat64View` | `Float64Array` | 8 bytes (`double`) |
| `PnpInt8View` | `ReadonlyInt8Array` | `PnpMutableInt8View` | `Int8Array` | 1 byte (`int8_t`) |
| `PnpUint8View` | `ReadonlyUint8Array` | `PnpMutableUint8View` | `Uint8Array` | 1 byte (`uint8_t`) |
| `PnpInt16View` | `ReadonlyInt16Array` | `PnpMutableInt16View` | `Int16Array` | 2 bytes (`int16_t`) |
| `PnpUint16View` | `ReadonlyUint16Array` | `PnpMutableUint16View` | `Uint16Array` | 2 bytes (`uint16_t`) |
| `PnpInt32View` | `ReadonlyInt32Array` | `PnpMutableInt32View` | `Int32Array` | 4 bytes (`int32_t`) |
| `PnpUint32View` | `ReadonlyUint32Array` | `PnpMutableUint32View` | `Uint32Array` | 4 bytes (`uint32_t`) |
| `PnpInt64View` | `ReadonlyBigInt64Array` | `PnpMutableInt64View` | `BigInt64Array` | 8 bytes (`int64_t`) |
| `PnpUint64View` | `ReadonlyBigUint64Array` | `PnpMutableUint64View` | `BigUint64Array` | 8 bytes (`uint64_t`) |

### Column Structs (Read-Only, Strided)

A column is one number per row that may be interleaved with others, such as `y` in `x0, y0, z0, x1, y1, z1`. Every column struct has a `const` pointer `data`, a `uint32_t length` counting **rows** and a `uint32_t stride`, and row `i` is `data[i * stride]`. There are no mutable columns. They exist for [column filter kernels](#6-column-filter-kernels), though any export may take them.

| C Column | TS Type | Element |
| :--- | :--- | :--- |
| `PnpFloat32Column` | `Float32Column` | `float` |
| `PnpFloat64Column` | `Float64Column` | `double` |
| `PnpInt32Column` | `Int32Column` | `int32_t` |
| `PnpUint32Column` | `Uint32Column` | `uint32_t` |

From TypeScript a column is an object, `{ data, offset, stride, length }`: the whole typed array, the element of row 0, the elements from one row to the next, and the number of rows. The host adds `offset` to the pointer, so C does not see it.

```ts
// The y of every row of an interleaved vec3 column
sum_heights({ data: positions, offset: 1, stride: 3, length: rowCount });
```

### Scalar Type Mappings

| C Type | TypeScript Type | Notes |
| :--- | :--- | :--- |
| `float`, `double` | `number` | Passed as `f32` / `f64` |
| `int8_t`, `uint8_t`, `int16_t`, `uint16_t`, `int32_t`, `uint32_t` | `number` | Range-checked exact integers at runtime |
| `int64_t`, `uint64_t` | `bigint` | Exact 64-bit signed/unsigned range check |
| `bool` (or `_Bool`) | `boolean` | Requires strict JS boolean |
| `void` | `void` | Allowed only as return type or sole parameter `(void)` |

---

## 2. Build-Time Signature Validation

The parser in [c-modules.ts](file:///home/jack/.t3/projects/tsdl/packages/core/src/cli/c-modules.ts) validates every top-level `PNP_EXPORT` declaration during both TypeScript typechecking (via the Content Mapper) and bundling (via the esbuild plugin). Comments, preprocessor lines, string/character literals, and tokens inside function bodies are ignored.

| Diagnostic Code | Mapper Code | Rejected Construct | Why It Is Rejected |
| :--- | :--- | :--- | :--- |
| `PNP_RAW_POINTER` | `1001` | `float *`, `const float *`, `void *`, `const char *`, `PnpFloat32View *`, pointer returns | Raw pointers hide element count, mutability, alignment, and ownership across the JS/C boundary. Use a typed `Pnp*View` struct instead. |
| `PNP_ARRAY_PARAM` | `1002` | `float values[]`, `uint8_t buf[16]` | C array parameters decay to raw pointers and discard length information. |
| `PNP_VARIADIC_PARAM` | `1003` | `...` | Variadic arguments cannot be statically typed, range-checked, or described in a fixed `PnpExportDesc` parameter table. |
| `PNP_NON_SCALAR_RETURN` | `1004` | Returning any `Pnp*View` or `Pnp*Column` | Views borrow JS `ArrayBuffer` storage for a single call; returning a view cannot express ownership or safe lifetime. |
| `PNP_UNSUPPORTED_TYPE` | `1005` | `int`, `long`, `size_t`, arbitrary structs, `void` parameters | Non-fixed-width C types vary across LP64, LLP64, and console ABIs, making JS/TypedArray mappings ambiguous. Always use fixed-width `stdint.h` types or `Pnp*View`. |
| `PNP_DUPLICATE_EXPORT` | `1006` | Repeated `PNP_EXPORT` name | Symbol names must be unique within a module (and across modules at link/compile time). |
| `PNP_STATIC_EXPORT` | `1007` | `static` before or after `PNP_EXPORT` | Internal linkage prevents generated thunk code from referencing the function. |
| `PNP_UNNAMED_PARAM` | `1008` | Unnamed parameter (e.g. `void f(float);`) | Parameter names are required for generated virtual `.ts` signatures and JS shim forwarding. |
| `PNP_INVALID_PARAM` / `PNP_INVALID_EXPORT` | `1009` / `1010` | Malformed syntax or non-function `PNP_EXPORT` | Exported items must be complete function declarations or definitions. |

`c-esbuild.ts` also checks for duplicate `PNP_EXPORT` symbol names across all compiled C modules in a bundle and fails the build if two `.c` files export the same name.

---

## 3. Runtime Validation Rules

Every call from JS enters `js_c_module_call` in [js_bindings_c_modules.c](file:///home/jack/.t3/projects/tsdl/packages/native/src/js_bindings_c_modules.c). Validation happens before invoking the C thunk:

- **Arity check:** rejects calls where `argc != desc->param_count` (`TypeError`).
- **Exact `TypedArray` matching:** checks `JS_GetTypedArrayType(val)` against the expected enum (for example, passing `Int32Array` or `Uint8Array` for `PnpFloat32View`, or `Uint8ClampedArray` for `PnpUint8View`, throws `TypeError`).
- **Buffer bounds, offset, alignment, and detachment:** extracts the backing `ArrayBuffer` with `JS_GetTypedArrayBuffer` and `JS_GetArrayBuffer`, then verifies:
  - The backing buffer is valid and not detached (propagates JS exception if detached).
  - `bytesPerElement == sizeof(T)`, `byteOffset % sizeof(T) == 0`, and `byteLength % sizeof(T) == 0` (`RangeError`).
  - `byteOffset <= bufferByteLength` and `byteLength <= bufferByteLength - byteOffset` (`RangeError`).
  - Element count fits in `uint32_t` (`count <= UINT32_MAX`, `RangeError`).
- **Empty views:** when `byteLength == 0`, the runtime sets `length = 0` and points `data` at an 8-byte aligned internal sentinel buffer (`k_empty_view_sentinel`) rather than `NULL`, avoiding null-pointer UB inside C loops or helpers.
- **Columns:** the argument must be an object, and `offset`, `stride` and `length` must be integer numbers in `uint32_t` range with `stride >= 1` (`TypeError` for a non-number, otherwise `RangeError`). `data` is checked like a view of the column's element type. Unless `length` is 0, `offset + (length - 1) * stride` must be below the element count of `data` (`RangeError`), computed so that it cannot overflow. An empty column gets the same sentinel pointer as an empty view. The host reads these properties before it uses any argument's buffer, so a getter cannot detach a buffer already checked.
- **Integer and boolean scalar checks:**
  - `bool`: requires a strict JS boolean (`JS_IsBool`, otherwise `TypeError`).
  - `float` / `double`: requires a JS number (`JS_IsNumber`, otherwise `TypeError`).
  - `int8_t`–`uint32_t`: requires a JS number (`TypeError`), finite and integral (`isfinite(d) && trunc(d) == d`, `RangeError`), and within the C type's exact `[min, max]` range (`RangeError`).
  - `int64_t` / `uint64_t`: requires a JS `BigInt` (`JS_IsBigInt`, `TypeError`) and verifies round-trip equality via `JS_NewBigInt64` / `JS_NewBigUint64` + `JS_IsStrictEqual` so out-of-range values throw `RangeError` instead of wrapping.
- **Return normalization:** `int8_t`/`int16_t` are sign-extended to `int32_t`, `uint8_t`/`uint16_t` are zero-extended to `uint32_t`, `int64_t`/`uint64_t` return as `BigInt`, `float`/`double` as `number`, `bool` as `boolean`, and `void` as `undefined`.
- **Fast path & descriptor checks:** calls with up to 16 arguments use stack buffers (`stack_args[16]`, `stack_abs[16]`), allocating on the heap only beyond 16 arguments. At module load time, `append_exports` rejects NULL descriptor tables with nonzero count, empty names, NULL thunks, invalid type kinds, and duplicate `(module_id, name)` entries.

---

## 4. Lifetimes, Invalidation & Length Relationships

- **Borrow duration:** views borrow the underlying JS `ArrayBuffer` only for the synchronous duration of the C call. The host pins each backing `ArrayBuffer` (`JSValue` refcount) before invoking `desc->thunk(args, &ret)` and releases all references immediately when the thunk returns.
- **Never retain `data` pointers:** do not stash `view.data` in globals, `static` variables, or long-lived C structs across calls. Once control returns to JS, the `ArrayBuffer` can be detached, resized, or freed.
- **Structural ECS invalidation:** archetype column arrays returned by `query.chunks()` borrow the archetype's live backing storage. Any structural mutation (spawning past capacity, despawning via swap-remove, adding/removing components) can reallocate or shift rows and invalidate previously captured chunk views. Always acquire views from `query.chunks()` right before calling into C.
- **Multi-view length responsibility:** the runtime validates each view independently against its own backing `TypedArray`; it does **not** enforce that two views passed to the same C function have equal lengths. C functions must validate relationships between multiple views before indexing:
  ```c
  if (position.length != velocity.length) {
    return;
  }
  ```
- **Aliasing:** the JS boundary does not prevent passing overlapping subarrays or passing the same `TypedArray` twice. C implementations must not assume disjoint buffers unless enforced by the function itself.

---

## 5. `query.chunks()` Typed Live Columns & Bulk Change Tracking

`query.chunks()` ([query.ts](file:///home/jack/.t3/projects/tsdl/packages/core/src/ecs/query.ts)) yields `{ count, entities, columns }` for each non-empty matching archetype:

- **Typed live columns:** `entities` and each typed column are returned as `.subarray(0, count * field.stride)` slices covering only the live rows (`count === 0` archetypes are skipped). Managed JS array columns are returned directly.
- **Read-only vs. mutable types:** read-only query terms expose `Readonly*Array` types (e.g. `ReadonlyFloat32Array`, `ReadonlyUint32Array`) matching const `Pnp*View` parameters; `mut(Component)` terms expose mutable `TypedArray` types (e.g. `Float32Array`, `Uint32Array`) matching `PnpMutable*View` parameters.
- **Bulk change tracking:** because raw typed-array writes bypass cursor setters, yielding a chunk immediately fills `changedTicks` for rows `[0, count)` of every present `mut(...)` component column with `world.changeTick`. Read-only columns are left untouched, and unyielded chunks are not marked until yielded.
- **Row-level filters:** `query.chunks()` throws if the query includes row-level filters such as `changed(...)`; iterate the `Query` directly when row-level filtering is needed.

---

## 6. Column Filter Kernels

A *filter kernel* is an exported C function that `where()` can run. `defineFilter` turns it into a filter. Check the [built-in filters](./ecs-and-app.md#built-in-filters) first, which need no C:

| Built-in | For |
| :--- | :--- |
| `lessThan`, `atMost`, `greaterThan`, `atLeast`, `equalTo`, `between` | one numeric column of any element type |
| `withinRect`, `withinCircle` | a point in two `f32` columns |
| `withinSphere` | a point in three `f32` columns |

For a condition they do not cover, write a kernel:

```c
#include <partsandpatterns.h>

/* Hexes within max_distance steps of a center, in axial coordinates. */
PNP_EXPORT uint32_t within_hex_distance(
  PnpMutableUint32View selected,
  uint32_t count,
  PnpInt32Column q,
  PnpInt32Column r,
  int32_t center_q,
  int32_t center_r,
  int32_t max_distance
) {
  if (count > selected.length) {
    count = selected.length;
  }
  uint32_t kept = 0;
  for (uint32_t i = 0; i < count; i++) {
    const uint32_t row = selected.data[i];
    if (row >= q.length || row >= r.length) {
      continue;
    }
    const int64_t dq = (int64_t)q.data[row * q.stride] - center_q;
    const int64_t dr = (int64_t)r.data[row * r.stride] - center_r;
    const int64_t ds = -dq - dr;
    const int64_t distance = ((dq < 0 ? -dq : dq) + (dr < 0 ? -dr : dr) + (ds < 0 ? -ds : ds)) / 2;
    if (distance <= max_distance) {
      selected.data[kept++] = row;
    }
  }
  return kept;
}
```

```ts
import { defineFilter } from "partsandpatterns/math";
import { within_hex_distance } from "./hex-distance.c";

const withinHexDistance = defineFilter(within_hex_distance);

const near = units.where(({ hex }) => withinHexDistance(hex.q, hex.r, 2, -1, 3));
```

The filter's arguments follow the kernel's parameters after `selected` and `count`: a column reference for each column struct, and a value for each scalar. `defineFilter` checks these types, including each column's element type. The same kernel filters a scalar field such as `hex.q` and a component of a composite one such as `transform.position.x`; only the stride differs.

### The kernel contract

- **Signature:** the first two parameters are `PnpMutableUint32View selected` and `uint32_t count`, and the result is `uint32_t`.
- **Input:** `selected[0..count)` holds candidate row numbers in ascending order.
- **Output:** move the rows that pass to the front of `selected`, **in the same order**, and return how many there are. Returning more than `count` throws.
- **Take columns, not views.** `defineFilter` rejects `Pnp*View` parameters after `selected` as a type error, mutable or not. Columns are read-only, since writes would skip change tracking and could change what other filters see.
- **Row `i` is `data[i * stride]`.** Always multiply by `stride`: it is 1 for a scalar field, 3 for a component of a `vec3` and 16 for a matrix translation. A kernel on a hot path may give stride 1 its own loop, as the built-ins do.
- **`length` is the archetype's live row count.** Only the rows listed in `selected` are candidates. Bounds-check each row against every column you index.
- **Match the element type:** `f32` fields and every component of `vec2`, `vec3`, `vec4`, `quat`, `color` and `mat4` are `PnpFloat32Column`; `u32` and `handle` are `PnpUint32Column`; `i32` is `PnpInt32Column`; `entityRef` is `PnpFloat64Column`. `bool` and `managed` fields cannot be passed.
- **No state between calls.** A kernel runs at most once per archetype per traversal, or with a single row for `get()`. It is skipped when no candidates are left, and for archetypes lacking a filtered component. Do not keep `data` pointers, and do not assume two columns are distinct: `position.x` and `position.y` share a buffer.

The host validates columns and scalars on each call as described above. It does not check the ordering rule.

A function written in TypeScript with the same signature also works, taking `Float32Column` and the like from `partsandpatterns/ecs`. Row `i` is `column.data[column.offset + i * column.stride]`. The column objects are reused from one archetype to the next, so do not keep them. Such a kernel needs no host, which helps in tests, but it is interpreted per row and gains little over a loop.

```ts
import type { Float32Column } from "partsandpatterns/ecs";
import { defineFilter } from "partsandpatterns/math";

const above = defineFilter((selected: Uint32Array, count: number, values: Float32Column, limit: number) => {
  let kept = 0;
  for (let i = 0; i < count; i++) {
    const row = selected[i]!;
    if (values.data[values.offset + row * values.stride]! > limit) selected[kept++] = row;
  }
  return kept;
});
```

---

## 7. TypeScript 7.1 Content Mapper & esbuild Integration

### TypeScript 7.1 Content Mapper

`partsandpatterns` declares its content mapper in [packages/core/package.json](file:///home/jack/.t3/projects/tsdl/packages/core/package.json):

```json
{
  "typescript": {
    "contentMapper": {
      "exec": ["node", "./bin/pnp-c-mapper.mjs"],
      "extensions": [".c"]
    }
  }
}
```

Enable it in a project's `tsconfig.json`:

```json
{
  "contentMappers": [
    { "package": "partsandpatterns", "extensions": [".c"] }
  ]
}
```

Run typechecking with external code enabled:

```sh
tsc --noEmit --runExternalCode
```

The mapper server ([c-content-mapper.ts](file:///home/jack/.t3/projects/tsdl/packages/core/src/cli/c-content-mapper.ts)) speaks LSP-framed JSON-RPC over stdio (`utf-16` position encoding, diagnostic source `partsandpatterns-c`). For each `.c` file it emits virtual `.ts` declarations (`export declare function ...`) plus span mappings so diagnostics and editor navigation point back to the `.c` source. `pnp-c-mapper.mjs` uses Node's built-in TypeScript stripping when available and falls back to bundling `c-content-mapper.ts` with `esbuild`.

### esbuild Plugin

`createCModulesPlugin({ rootDir, onModule })` ([c-esbuild.ts](file:///home/jack/.t3/projects/tsdl/packages/core/src/cli/c-esbuild.ts)) handles `.c` imports during bundling:

1. Parses and validates `PNP_EXPORT` signatures via `parseCExports`; signature errors fail the esbuild build with mapped file/line/column diagnostics.
2. Normalizes a module ID relative to `rootDir` (`deriveCModuleId`).
3. Emits a lazy TypeScript/JS shim that calls `getNativeHostGlobal()?.cModules.bind(moduleId, name)` on first use.
4. Reports each discovered `CompiledCModule` via `onModule` so the CLI can compile the C sources and generated thunk with `-std=c99 -O2` and `-I<packages/native/include>`.

Compiler detection checks `options.cc`, then `CC`, then `["clang", "cc", "gcc"]` on macOS or `["cc", "clang", "gcc"]` on other platforms.

---

## 8. Target Integration, Static Linking & Exercised Toolchains

There is **no runtime C compilation** anywhere in the native host or exported games. All C modules are compiled ahead of time:

- **Development / Run (`partsandpatterns run`, `partsandpatterns dev`):**
  - `compileCModulesShared()` compiles all imported `.c` files and a generated `"shared"` thunk (`pnp_get_module_exports`) into a single shared library (`game-c-modules.so` / `.dylib` / `.dll`).
  - The CLI passes `--c-module <path>` to `partsandpatterns-host`, which loads it once at startup via `SDL_LoadObject` / `SDL_LoadFunction`.
  - During JS hot-reload in `dev` mode, `.c` signatures are re-validated by the esbuild plugin, while the C shared library loaded at startup remains active for the lifetime of the host process.
- **Release / Static & Console Targets (`partsandpatterns build`):**
  - `compileCModulesStaticObjects()` compiles each `.c` file and a generated `"static"` thunk (`pnp_get_static_exports`) into `.o` object files (under `.pp-build-*/c-obj`).
  - The native host provides a weak default `pnp_get_static_exports` returning `0` / `NULL` ([c_static_default.c](file:///home/jack/.t3/projects/tsdl/packages/native/src/c_static_default.c)) and builds `libpartsandpatterns-host-static.a`.
  - Linking the compiled `.o` objects (including `pnp_c_static_thunk.o`) with `libpartsandpatterns-host-static.a` overrides the weak symbol so static and console targets execute imported C modules with no dynamic loader and no runtime compilation.

The Linux x64 release package includes the headers, the static host archives and the content mapper. Importing C modules from an installed package needs a C compiler for `run` and `dev`, and also a C++ compiler for `build`.

### Exercised Toolchains

Verified in this workspace on:

- **Platform:** Linux x64 (`Linux 7.0.12-201.fc44.x86_64 x86_64`)
- **C compiler:** `cc (GCC) 16.1.1 20260515 (Red Hat 16.1.1-2)`
- **TypeScript:** `typescript@7.1.2` (`tsc --noEmit --runExternalCode`)
- **Embedded JS runtime:** `quickjs-ng` (C11 host)
- **Bundler / test runner:** `esbuild@^0.28.2`, `Bun v1.3.14`

### Benchmark

Run the 25,000-entity `integrate(position.x, velocity.x, dt)` QuickJS benchmark (comparing pure JS ECS query iteration against `query.chunks()` + imported C `integrate()` and asserting identical final `Float32Array` values):

```sh
bun scripts/bench-c-modules.ts
```

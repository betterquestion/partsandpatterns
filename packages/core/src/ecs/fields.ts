import { Color, Mat4, Quat, Vec2, Vec3, Vec4, type QuatLike, type Vec2Like, type Vec3Like } from "../math/index.ts";
import { NULL_ENTITY, type Entity } from "./entity.ts";

export type Handle<T = unknown> = number & { readonly __handleType?: T };

export type TypedArray = Float32Array | Float64Array | Uint32Array | Int32Array | Uint8Array;
export type ColumnStorage = TypedArray | unknown[];

interface ReadonlyTypedArrayView<TElement, TSelf, TCopy, TTag extends string> {
  readonly [index: number]: TElement,
  readonly [Symbol.toStringTag]: TTag,
  readonly BYTES_PER_ELEMENT: number,
  readonly buffer: ArrayBufferLike,
  readonly byteLength: number,
  readonly byteOffset: number,
  readonly length: number,
  at(index: number): TElement | undefined,
  entries(): ArrayIterator<[number, TElement]>,
  every(predicate: (value: TElement, index: number, array: TSelf) => unknown, thisArg?: unknown): boolean,
  filter(predicate: (value: TElement, index: number, array: TSelf) => unknown, thisArg?: unknown): TCopy,
  find(predicate: (value: TElement, index: number, obj: TSelf) => unknown, thisArg?: unknown): TElement | undefined,
  findIndex(predicate: (value: TElement, index: number, obj: TSelf) => unknown, thisArg?: unknown): number,
  forEach(callbackfn: (value: TElement, index: number, array: TSelf) => void, thisArg?: unknown): void,
  includes(searchElement: TElement, fromIndex?: number): boolean,
  indexOf(searchElement: TElement, fromIndex?: number): number,
  join(separator?: string): string,
  keys(): ArrayIterator<number>,
  lastIndexOf(searchElement: TElement, fromIndex?: number): number,
  map(callbackfn: (value: TElement, index: number, array: TSelf) => TElement, thisArg?: unknown): TCopy,
  reduce(callbackfn: (previousValue: TElement, currentValue: TElement, currentIndex: number, array: TSelf) => TElement): TElement,
  reduce(callbackfn: (previousValue: TElement, currentValue: TElement, currentIndex: number, array: TSelf) => TElement, initialValue: TElement): TElement,
  reduce<U>(callbackfn: (previousValue: U, currentValue: TElement, currentIndex: number, array: TSelf) => U, initialValue: U): U,
  reduceRight(callbackfn: (previousValue: TElement, currentValue: TElement, currentIndex: number, array: TSelf) => TElement): TElement,
  reduceRight(callbackfn: (previousValue: TElement, currentValue: TElement, currentIndex: number, array: TSelf) => TElement, initialValue: TElement): TElement,
  reduceRight<U>(callbackfn: (previousValue: U, currentValue: TElement, currentIndex: number, array: TSelf) => U, initialValue: U): U,
  slice(start?: number, end?: number): TCopy,
  some(predicate: (value: TElement, index: number, array: TSelf) => unknown, thisArg?: unknown): boolean,
  subarray(begin?: number, end?: number): TSelf,
  toLocaleString(): string,
  toString(): string,
  values(): ArrayIterator<TElement>,
  [Symbol.iterator](): ArrayIterator<TElement>
}

export interface ReadonlyFloat32Array extends ReadonlyTypedArrayView<number, ReadonlyFloat32Array, Float32Array, "Float32Array"> {}
export interface ReadonlyFloat64Array extends ReadonlyTypedArrayView<number, ReadonlyFloat64Array, Float64Array, "Float64Array"> {}
export interface ReadonlyUint32Array extends ReadonlyTypedArrayView<number, ReadonlyUint32Array, Uint32Array, "Uint32Array"> {}
export interface ReadonlyInt32Array extends ReadonlyTypedArrayView<number, ReadonlyInt32Array, Int32Array, "Int32Array"> {}
export interface ReadonlyUint8Array extends ReadonlyTypedArrayView<number, ReadonlyUint8Array, Uint8Array, "Uint8Array"> {}
export interface ReadonlyInt8Array extends ReadonlyTypedArrayView<number, ReadonlyInt8Array, Int8Array, "Int8Array"> {}
export interface ReadonlyInt16Array extends ReadonlyTypedArrayView<number, ReadonlyInt16Array, Int16Array, "Int16Array"> {}
export interface ReadonlyUint16Array extends ReadonlyTypedArrayView<number, ReadonlyUint16Array, Uint16Array, "Uint16Array"> {}
export interface ReadonlyBigInt64Array extends ReadonlyTypedArrayView<bigint, ReadonlyBigInt64Array, BigInt64Array, "BigInt64Array"> {}
export interface ReadonlyBigUint64Array extends ReadonlyTypedArrayView<bigint, ReadonlyBigUint64Array, BigUint64Array, "BigUint64Array"> {}

export type ReadonlyTypedArray =
  | ReadonlyFloat32Array
  | ReadonlyFloat64Array
  | ReadonlyUint32Array
  | ReadonlyInt32Array
  | ReadonlyUint8Array;

export type ReadonlyColumnStorage = ReadonlyTypedArray | readonly unknown[];

interface ColumnOf<TData> {
  /** The whole typed array, starting at element 0. */
  readonly data: TData,
  /** Element of row 0. */
  readonly offset: number,
  /** Elements from one row to the next. */
  readonly stride: number,
  /** Number of rows. */
  readonly length: number
}

/**
 * A read-only column that may be interleaved with others, as filter kernels receive it: row `i`
 * is `data[offset + i * stride]`. It is only valid during the call.
 */
export interface Float32Column extends ColumnOf<ReadonlyFloat32Array> {}
export interface Float64Column extends ColumnOf<ReadonlyFloat64Array> {}
export interface Int32Column extends ColumnOf<ReadonlyInt32Array> {}
export interface Uint32Column extends ColumnOf<ReadonlyUint32Array> {}

export type WriteHook = () => void;

export interface CursorRowRef {
  row: number
}

export interface ChangeTickSource {
  readonly _changeTick: number
}

function throwReadOnly(): never {
  throw new Error("Cannot mutate a read-only ECS component view. Wrap the component in mut(Component) in your query.");
}

export class Vec2View {
  private buf!: Float32Array;
  private state: CursorRowRef = { row: 0 };
  private ticks: Uint32Array | null = null;
  private revs: Uint32Array | null = null;
  private revSlot = 0;
  private tickSource: ChangeTickSource | null = null;
  private onWrite: WriteHook | null = null;
  private readOnly = false;

  _bind(buf: Float32Array, row: number, onWrite: WriteHook | null, readOnly = false): void {
    this.buf = buf;
    this.state.row = row;
    this.ticks = null;
    this.tickSource = null;
    this.onWrite = onWrite;
    this.readOnly = readOnly;
  }

  _attachCursor(state: CursorRowRef, tickSource: ChangeTickSource, readOnly: boolean): void {
    this.state = state;
    this.tickSource = tickSource;
    this.onWrite = null;
    this.readOnly = readOnly;
  }

  _bindArchetype(buf: Float32Array, ticks: Uint32Array | null, revs: Uint32Array | null = null, revSlot = 0): void {
    this.buf = buf;
    this.ticks = ticks;
    this.revs = revs;
    this.revSlot = revSlot;
  }

  get x(): number { return this.buf[this.state.row * 2]!; }
  set x(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 2] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  get y(): number { return this.buf[this.state.row * 2 + 1]!; }
  set y(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 2 + 1] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  set(x: number, y: number): this {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    const o = r * 2;
    this.buf[o] = x;
    this.buf[o + 1] = y;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
    return this;
  }

  copy(v: Vec2Like): this {
    if(Array.isArray(v)) {
      return this.set(v[0], v[1]);
    }
    const obj = v as { readonly x: number, readonly y: number };
    return this.set(obj.x, obj.y);
  }

  toVec2(out = new Vec2()): Vec2 {
    const o = this.state.row * 2;
    return out.set(this.buf[o]!, this.buf[o + 1]!);
  }
}

export class Vec3View {
  private buf!: Float32Array;
  private state: CursorRowRef = { row: 0 };
  private ticks: Uint32Array | null = null;
  private revs: Uint32Array | null = null;
  private revSlot = 0;
  private tickSource: ChangeTickSource | null = null;
  private onWrite: WriteHook | null = null;
  private readOnly = false;

  _bind(buf: Float32Array, row: number, onWrite: WriteHook | null, readOnly = false): void {
    this.buf = buf;
    this.state.row = row;
    this.ticks = null;
    this.tickSource = null;
    this.onWrite = onWrite;
    this.readOnly = readOnly;
  }

  _attachCursor(state: CursorRowRef, tickSource: ChangeTickSource, readOnly: boolean): void {
    this.state = state;
    this.tickSource = tickSource;
    this.onWrite = null;
    this.readOnly = readOnly;
  }

  _bindArchetype(buf: Float32Array, ticks: Uint32Array | null, revs: Uint32Array | null = null, revSlot = 0): void {
    this.buf = buf;
    this.ticks = ticks;
    this.revs = revs;
    this.revSlot = revSlot;
  }

  get x(): number { return this.buf[this.state.row * 3]!; }
  set x(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 3] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  get y(): number { return this.buf[this.state.row * 3 + 1]!; }
  set y(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 3 + 1] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  get z(): number { return this.buf[this.state.row * 3 + 2]!; }
  set z(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 3 + 2] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  set(x: number, y: number, z: number): this {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    const o = r * 3;
    this.buf[o] = x;
    this.buf[o + 1] = y;
    this.buf[o + 2] = z;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
    return this;
  }

  add(dx: number, dy: number, dz: number): this {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    const o = r * 3;
    this.buf[o] = this.buf[o]! + dx;
    this.buf[o + 1] = this.buf[o + 1]! + dy;
    this.buf[o + 2] = this.buf[o + 2]! + dz;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
    return this;
  }

  copy(v: Vec3Like): this {
    if(Array.isArray(v)) {
      return this.set(v[0], v[1], v[2]);
    }
    const obj = v as { readonly x: number, readonly y: number, readonly z: number };
    return this.set(obj.x, obj.y, obj.z);
  }

  toVec3(out = new Vec3()): Vec3 {
    const o = this.state.row * 3;
    return out.set(this.buf[o]!, this.buf[o + 1]!, this.buf[o + 2]!);
  }
}

export class Vec4View {
  private buf!: Float32Array;
  private state: CursorRowRef = { row: 0 };
  private ticks: Uint32Array | null = null;
  private revs: Uint32Array | null = null;
  private revSlot = 0;
  private tickSource: ChangeTickSource | null = null;
  private onWrite: WriteHook | null = null;
  private readOnly = false;

  _bind(buf: Float32Array, row: number, onWrite: WriteHook | null, readOnly = false): void {
    this.buf = buf;
    this.state.row = row;
    this.ticks = null;
    this.tickSource = null;
    this.onWrite = onWrite;
    this.readOnly = readOnly;
  }

  _attachCursor(state: CursorRowRef, tickSource: ChangeTickSource, readOnly: boolean): void {
    this.state = state;
    this.tickSource = tickSource;
    this.onWrite = null;
    this.readOnly = readOnly;
  }

  _bindArchetype(buf: Float32Array, ticks: Uint32Array | null, revs: Uint32Array | null = null, revSlot = 0): void {
    this.buf = buf;
    this.ticks = ticks;
    this.revs = revs;
    this.revSlot = revSlot;
  }

  get x(): number { return this.buf[this.state.row * 4]!; }
  set x(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 4] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  get y(): number { return this.buf[this.state.row * 4 + 1]!; }
  set y(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 4 + 1] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  get z(): number { return this.buf[this.state.row * 4 + 2]!; }
  set z(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 4 + 2] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  get w(): number { return this.buf[this.state.row * 4 + 3]!; }
  set w(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 4 + 3] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  set(x: number, y: number, z: number, w: number): this {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    const o = r * 4;
    this.buf[o] = x;
    this.buf[o + 1] = y;
    this.buf[o + 2] = z;
    this.buf[o + 3] = w;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
    return this;
  }

  toVec4(out = new Vec4()): Vec4 {
    const o = this.state.row * 4;
    return out.set(
      this.buf[o]!,
      this.buf[o + 1]!,
      this.buf[o + 2]!,
      this.buf[o + 3]!
    );
  }
}

export class QuatView {
  private buf!: Float32Array;
  private state: CursorRowRef = { row: 0 };
  private ticks: Uint32Array | null = null;
  private revs: Uint32Array | null = null;
  private revSlot = 0;
  private tickSource: ChangeTickSource | null = null;
  private onWrite: WriteHook | null = null;
  private readOnly = false;

  _bind(buf: Float32Array, row: number, onWrite: WriteHook | null, readOnly = false): void {
    this.buf = buf;
    this.state.row = row;
    this.ticks = null;
    this.tickSource = null;
    this.onWrite = onWrite;
    this.readOnly = readOnly;
  }

  _attachCursor(state: CursorRowRef, tickSource: ChangeTickSource, readOnly: boolean): void {
    this.state = state;
    this.tickSource = tickSource;
    this.onWrite = null;
    this.readOnly = readOnly;
  }

  _bindArchetype(buf: Float32Array, ticks: Uint32Array | null, revs: Uint32Array | null = null, revSlot = 0): void {
    this.buf = buf;
    this.ticks = ticks;
    this.revs = revs;
    this.revSlot = revSlot;
  }

  get x(): number { return this.buf[this.state.row * 4]!; }
  set x(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 4] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  get y(): number { return this.buf[this.state.row * 4 + 1]!; }
  set y(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 4 + 1] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  get z(): number { return this.buf[this.state.row * 4 + 2]!; }
  set z(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 4 + 2] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  get w(): number { return this.buf[this.state.row * 4 + 3]!; }
  set w(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 4 + 3] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  set(x: number, y: number, z: number, w: number): this {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    const o = r * 4;
    this.buf[o] = x;
    this.buf[o + 1] = y;
    this.buf[o + 2] = z;
    this.buf[o + 3] = w;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
    return this;
  }

  copy(q: QuatLike): this {
    return this.set(q.x, q.y, q.z, q.w);
  }

  multiply(b: QuatLike): this {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    const o = r * 4;
    const ax = this.buf[o]!;
    const ay = this.buf[o + 1]!;
    const az = this.buf[o + 2]!;
    const aw = this.buf[o + 3]!;
    const bx = b.x;
    const by = b.y;
    const bz = b.z;
    const bw = b.w;

    this.buf[o] = aw * bx + ax * bw + ay * bz - az * by;
    this.buf[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
    this.buf[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
    this.buf[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
    return this;
  }

  toQuat(out = new Quat()): Quat {
    const o = this.state.row * 4;
    return out.set(
      this.buf[o]!,
      this.buf[o + 1]!,
      this.buf[o + 2]!,
      this.buf[o + 3]!
    );
  }
}

export class Mat4View {
  private buf!: Float32Array;
  private state: CursorRowRef = { row: 0 };
  private ticks: Uint32Array | null = null;
  private revs: Uint32Array | null = null;
  private revSlot = 0;
  private tickSource: ChangeTickSource | null = null;
  private onWrite: WriteHook | null = null;
  private readOnly = false;

  _bind(buf: Float32Array, row: number, onWrite: WriteHook | null, readOnly = false): void {
    this.buf = buf;
    this.state.row = row;
    this.ticks = null;
    this.tickSource = null;
    this.onWrite = onWrite;
    this.readOnly = readOnly;
  }

  _attachCursor(state: CursorRowRef, tickSource: ChangeTickSource, readOnly: boolean): void {
    this.state = state;
    this.tickSource = tickSource;
    this.onWrite = null;
    this.readOnly = readOnly;
  }

  _bindArchetype(buf: Float32Array, ticks: Uint32Array | null, revs: Uint32Array | null = null, revSlot = 0): void {
    this.buf = buf;
    this.ticks = ticks;
    this.revs = revs;
    this.revSlot = revSlot;
  }

  get data(): Float32Array {
    const o = this.state.row * 16;
    return this.buf.slice(o, o + 16);
  }

  at(index: number): number {
    if(!Number.isInteger(index) || index < 0 || index >= 16) {
      throw new RangeError(`Mat4View index ${index} out of bounds (expected integer 0..15)`);
    }
    return this.buf[this.state.row * 16 + index]!;
  }

  set(index: number, value: number): this {
    if(this.readOnly) throwReadOnly();
    if(!Number.isInteger(index) || index < 0 || index >= 16) {
      throw new RangeError(`Mat4View index ${index} out of bounds (expected integer 0..15)`);
    }
    const r = this.state.row;
    this.buf[r * 16 + index] = value;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
    return this;
  }

  setData(values: ArrayLike<number>): this {
    if(this.readOnly) throwReadOnly();
    if(values.length < 16) {
      throw new RangeError(`Mat4View.setData() requires at least 16 values, got ${values.length}`);
    }
    const r = this.state.row;
    const o = r * 16;
    for(let i = 0; i < 16; i++) {
      this.buf[o + i] = values[i]!;
    }
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
    return this;
  }

  setIdentity(): this {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    const o = r * 16;
    for(let i = 0; i < 16; i++) this.buf[o + i] = 0;
    this.buf[o] = 1;
    this.buf[o + 5] = 1;
    this.buf[o + 10] = 1;
    this.buf[o + 15] = 1;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
    return this;
  }

  copy(m: Mat4): this {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf.set(m.data, r * 16);
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
    return this;
  }

  toMat4(out = new Mat4()): Mat4 {
    const o = this.state.row * 16;
    out.data.set(this.buf.subarray(o, o + 16));
    return out;
  }
}

export class ColorView {
  private buf!: Float32Array;
  private state: CursorRowRef = { row: 0 };
  private ticks: Uint32Array | null = null;
  private revs: Uint32Array | null = null;
  private revSlot = 0;
  private tickSource: ChangeTickSource | null = null;
  private onWrite: WriteHook | null = null;
  private readOnly = false;

  _bind(buf: Float32Array, row: number, onWrite: WriteHook | null, readOnly = false): void {
    this.buf = buf;
    this.state.row = row;
    this.ticks = null;
    this.tickSource = null;
    this.onWrite = onWrite;
    this.readOnly = readOnly;
  }

  _attachCursor(state: CursorRowRef, tickSource: ChangeTickSource, readOnly: boolean): void {
    this.state = state;
    this.tickSource = tickSource;
    this.onWrite = null;
    this.readOnly = readOnly;
  }

  _bindArchetype(buf: Float32Array, ticks: Uint32Array | null, revs: Uint32Array | null = null, revSlot = 0): void {
    this.buf = buf;
    this.ticks = ticks;
    this.revs = revs;
    this.revSlot = revSlot;
  }

  get r(): number { return this.buf[this.state.row * 4]!; }
  set r(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 4] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  get g(): number { return this.buf[this.state.row * 4 + 1]!; }
  set g(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 4 + 1] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  get b(): number { return this.buf[this.state.row * 4 + 2]!; }
  set b(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 4 + 2] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  get a(): number { return this.buf[this.state.row * 4 + 3]!; }
  set a(v: number) {
    if(this.readOnly) throwReadOnly();
    const r = this.state.row;
    this.buf[r * 4 + 3] = v;
    if(this.ticks) {
      this.ticks[r] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
  }

  set(r: number, g: number, b: number, a = 1): this {
    if(this.readOnly) throwReadOnly();
    const row = this.state.row;
    const o = row * 4;
    this.buf[o] = r;
    this.buf[o + 1] = g;
    this.buf[o + 2] = b;
    this.buf[o + 3] = a;
    if(this.ticks) {
      this.ticks[row] = this.tickSource!._changeTick;
      if(this.revs) this.revs[this.revSlot] = (this.revs[this.revSlot]! + 1) >>> 0;
    } else this.onWrite?.();
    return this;
  }

  copy(c: Color): this {
    return this.set(c.r, c.g, c.b, c.a);
  }

  toColor(out = new Color()): Color {
    const o = this.state.row * 4;
    return out.set(
      this.buf[o]!,
      this.buf[o + 1]!,
      this.buf[o + 2]!,
      this.buf[o + 3]!
    );
  }
}

export interface ReadonlyVec2View {
  readonly x: number,
  readonly y: number,
  toVec2(out?: Vec2): Vec2
}

export interface ReadonlyVec3View {
  readonly x: number,
  readonly y: number,
  readonly z: number,
  toVec3(out?: Vec3): Vec3
}

export interface ReadonlyVec4View {
  readonly x: number,
  readonly y: number,
  readonly z: number,
  readonly w: number,
  toVec4(out?: Vec4): Vec4
}

export interface ReadonlyQuatView {
  readonly x: number,
  readonly y: number,
  readonly z: number,
  readonly w: number,
  toQuat(out?: Quat): Quat
}

export interface ReadonlyMat4View {
  readonly data: Float32Array,
  at(index: number): number,
  toMat4(out?: Mat4): Mat4
}

export interface ReadonlyColorView {
  readonly r: number,
  readonly g: number,
  readonly b: number,
  readonly a: number,
  toColor(out?: Color): Color
}

export type ReadonlyFieldValue<V> =
  V extends Vec2View
    ? ReadonlyVec2View
    : V extends Vec3View
      ? ReadonlyVec3View
      : V extends Vec4View
        ? ReadonlyVec4View
        : V extends QuatView
          ? ReadonlyQuatView
          : V extends Mat4View
            ? ReadonlyMat4View
            : V extends ColorView
              ? ReadonlyColorView
              : V;

export type FieldKind =
  | "f32"
  | "u32"
  | "i32"
  | "bool"
  | "vec2"
  | "vec3"
  | "vec4"
  | "quat"
  | "mat4"
  | "color"
  | "handle"
  | "entityRef"
  | "managed";

export interface FieldDescriptor<TValue = unknown, TInit = TValue, TKind extends FieldKind = FieldKind> {
  readonly kind: TKind,
  readonly stride: number,
  readonly defaultValue: unknown,
  readonly __value?: TValue,
  readonly __init?: TInit
}

export type FieldColumnStorage<F> =
  F extends FieldDescriptor<infer V, any, infer K>
    ? FieldKind extends K
      ? ColumnStorage
      : K extends "f32" | "vec2" | "vec3" | "vec4" | "quat" | "mat4" | "color"
        ? Float32Array
        : K extends "u32" | "handle"
          ? Uint32Array
          : K extends "i32"
            ? Int32Array
            : K extends "bool"
              ? Uint8Array
              : K extends "entityRef"
                ? Float64Array
                : K extends "managed"
                  ? V[]
                  : ColumnStorage
    : never;

export type ReadonlyFieldColumnStorage<F> =
  F extends FieldDescriptor<infer V, any, infer K>
    ? FieldKind extends K
      ? ReadonlyColumnStorage
      : K extends "f32" | "vec2" | "vec3" | "vec4" | "quat" | "mat4" | "color"
        ? ReadonlyFloat32Array
        : K extends "u32" | "handle"
          ? ReadonlyUint32Array
          : K extends "i32"
            ? ReadonlyInt32Array
            : K extends "bool"
              ? ReadonlyUint8Array
              : K extends "entityRef"
                ? ReadonlyFloat64Array
                : K extends "managed"
                  ? readonly V[]
                  : ReadonlyColumnStorage
    : never;

export function f32(defaultValue = 0): FieldDescriptor<number, number, "f32"> {
  return { kind: "f32", stride: 1, defaultValue };
}

export function u32(defaultValue = 0): FieldDescriptor<number, number, "u32"> {
  return { kind: "u32", stride: 1, defaultValue };
}

export function i32(defaultValue = 0): FieldDescriptor<number, number, "i32"> {
  return { kind: "i32", stride: 1, defaultValue };
}

export function bool(defaultValue = false): FieldDescriptor<boolean, boolean, "bool"> {
  return { kind: "bool", stride: 1, defaultValue };
}

export function vec2(x = 0, y = 0): FieldDescriptor<Vec2View, Vec2Like, "vec2"> {
  return { kind: "vec2", stride: 2, defaultValue: [x, y] as const };
}

export function vec3(x = 0, y = 0, z = 0): FieldDescriptor<Vec3View, Vec3Like, "vec3"> {
  return { kind: "vec3", stride: 3, defaultValue: [x, y, z] as const };
}

export function vec4(x = 0, y = 0, z = 0, w = 0): FieldDescriptor<Vec4View, Vec4 | readonly [number, number, number, number], "vec4"> {
  return { kind: "vec4", stride: 4, defaultValue: [x, y, z, w] as const };
}

export function quat(x = 0, y = 0, z = 0, w = 1): FieldDescriptor<QuatView, QuatLike, "quat"> {
  return { kind: "quat", stride: 4, defaultValue: [x, y, z, w] as const };
}

export function mat4(): FieldDescriptor<Mat4View, Mat4, "mat4"> {
  return {
    kind: "mat4",
    stride: 16,
    defaultValue: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const
  };
}

export function color(r = 1, g = 1, b = 1, a = 1): FieldDescriptor<ColorView, Color, "color"> {
  return { kind: "color", stride: 4, defaultValue: [r, g, b, a] as const };
}

export function handle<T = unknown>(): FieldDescriptor<Handle<T>, Handle<T>, "handle"> {
  return { kind: "handle", stride: 1, defaultValue: 0 };
}

export function entityRef(): FieldDescriptor<Entity, Entity, "entityRef"> {
  return { kind: "entityRef", stride: 1, defaultValue: NULL_ENTITY };
}

export function managed<T>(init: () => T): FieldDescriptor<T, T, "managed"> {
  return { kind: "managed", stride: 1, defaultValue: init };
}

export function allocateColumn(field: FieldDescriptor, capacity: number): ColumnStorage {
  switch(field.kind) {
    case "f32":
    case "vec2":
    case "vec3":
    case "vec4":
    case "quat":
    case "mat4":
    case "color":
      return new Float32Array(capacity * field.stride);
    case "u32":
    case "handle":
      return new Uint32Array(capacity);
    case "i32":
      return new Int32Array(capacity);
    case "bool":
      return new Uint8Array(capacity);
    case "entityRef":
      return new Float64Array(capacity);
    case "managed":
      return Array.from<unknown>({ length: capacity });
  }
}

export function growColumn(field: FieldDescriptor, oldCol: ColumnStorage, newCapacity: number): ColumnStorage {
  const next = allocateColumn(field, newCapacity);
  if(Array.isArray(next) && Array.isArray(oldCol)) {
    for(let i = 0; i < oldCol.length; i++) {
      next[i] = oldCol[i];
    }
  } else {
    (next as TypedArray).set(oldCol as TypedArray);
  }
  return next;
}

export function writeFieldValue(field: FieldDescriptor, col: ColumnStorage, row: number, value: unknown): void {
  const offset = row * field.stride;
  switch(field.kind) {
    case "f32":
    case "u32":
    case "i32":
    case "handle":
    case "entityRef":
      (col as TypedArray)[offset] = value !== undefined ? (value as number) : (field.defaultValue as number);
      break;
    case "bool":
      (col as Uint8Array)[offset] = (value !== undefined ? (value as boolean) : (field.defaultValue as boolean)) ? 1 : 0;
      break;
    case "vec2": {
      const buf = col as Float32Array;
      const v = value ?? field.defaultValue;
      if(Array.isArray(v)) {
        buf[offset] = v[0] as number;
        buf[offset + 1] = v[1] as number;
      } else {
        const obj = v as { x: number, y: number };
        buf[offset] = obj.x;
        buf[offset + 1] = obj.y;
      }
      break;
    }
    case "vec3": {
      const buf = col as Float32Array;
      const v = value ?? field.defaultValue;
      if(Array.isArray(v)) {
        buf[offset] = v[0] as number;
        buf[offset + 1] = v[1] as number;
        buf[offset + 2] = v[2] as number;
      } else {
        const obj = v as { x: number, y: number, z: number };
        buf[offset] = obj.x;
        buf[offset + 1] = obj.y;
        buf[offset + 2] = obj.z;
      }
      break;
    }
    case "vec4":
    case "quat": {
      const buf = col as Float32Array;
      const v = value ?? field.defaultValue;
      if(Array.isArray(v)) {
        buf[offset] = v[0] as number;
        buf[offset + 1] = v[1] as number;
        buf[offset + 2] = v[2] as number;
        buf[offset + 3] = v[3] as number;
      } else {
        const obj = v as { x: number, y: number, z: number, w: number };
        buf[offset] = obj.x;
        buf[offset + 1] = obj.y;
        buf[offset + 2] = obj.z;
        buf[offset + 3] = obj.w;
      }
      break;
    }
    case "mat4": {
      // set() copies in native code, far faster than a loop over 16 elements.
      const source = value instanceof Mat4 ? value.data : (field.defaultValue as readonly number[]);
      (col as Float32Array).set(source, offset);
      break;
    }
    case "color": {
      const buf = col as Float32Array;
      const v = value ?? field.defaultValue;
      if(Array.isArray(v)) {
        buf[offset] = v[0] as number;
        buf[offset + 1] = v[1] as number;
        buf[offset + 2] = v[2] as number;
        buf[offset + 3] = v[3] as number;
      } else {
        const obj = v as { r: number, g: number, b: number, a: number };
        buf[offset] = obj.r;
        buf[offset + 1] = obj.g;
        buf[offset + 2] = obj.b;
        buf[offset + 3] = obj.a;
      }
      break;
    }
    case "managed": {
      // Defaults are made by World.writeManagedDefaults(), because their factories are user code.
      // Until then the row keeps its value, which is undefined in a new row.
      if(value !== undefined) (col as unknown[])[offset] = value;
      break;
    }
  }
}

export function copyFieldRow(
  field: FieldDescriptor,
  srcCol: ColumnStorage,
  srcRow: number,
  dstCol: ColumnStorage,
  dstRow: number
): void {
  const s = field.stride;
  const srcOff = srcRow * s;
  const dstOff = dstRow * s;
  if(Array.isArray(dstCol) && Array.isArray(srcCol)) {
    dstCol[dstOff] = srcCol[srcOff];
  } else {
    const src = srcCol as TypedArray;
    const dst = dstCol as TypedArray;
    for(let i = 0; i < s; i++) {
      dst[dstOff + i] = src[srcOff + i]!;
    }
  }
}

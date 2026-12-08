export declare const MUTABLE_TYPE: unique symbol;

export type ExclusiveReadonly<T, K extends keyof T> = Readonly<Omit<T, K>> & {
  readonly [MUTABLE_TYPE]?: T
};

export interface ResourceToken<TWrite = unknown, TRead = Readonly<TWrite>> {
  readonly __kind: "resource",
  readonly id: number,
  readonly name: string,
  readonly defaultFactory?: () => TWrite,
  readonly __writeType?: TWrite,
  readonly __readType?: TRead
}

export interface DefaultResourceToken<TWrite = unknown, TRead = Readonly<TWrite>> extends ResourceToken<TWrite, TRead> {
  readonly defaultFactory: () => TWrite
}

let nextResourceId = 1;

export function defineResource<TWrite, TRead = Readonly<TWrite>>(
  name: string,
  defaultFactory: () => TWrite
): DefaultResourceToken<TWrite, TRead>;
export function defineResource<TWrite, TRead = Readonly<TWrite>>(
  name: string
): ResourceToken<TWrite, TRead>;
export function defineResource<TWrite, TRead = Readonly<TWrite>>(
  name: string,
  defaultFactory?: () => TWrite
): ResourceToken<TWrite, TRead> {
  return {
    __kind: "resource",
    id: nextResourceId++,
    name,
    defaultFactory
  };
}

export interface MutMarker<T> {
  readonly __kind: "mut",
  readonly target: T
}

export function mut<T>(target: T): MutMarker<T> {
  return {
    __kind: "mut",
    target
  };
}

export function isMutMarker(value: unknown): value is MutMarker<unknown> {
  return typeof value === "object" && value !== null && (value as { __kind?: string }).__kind === "mut";
}

export interface ResourceToken<T = unknown> {
  readonly __kind: "resource",
  readonly id: number,
  readonly name: string,
  readonly defaultFactory?: () => T,
  readonly __type?: T
}

export interface DefaultResourceToken<T = unknown> extends ResourceToken<T> {
  readonly defaultFactory: () => T
}

let nextResourceId = 1;

export function defineResource<T>(name: string, defaultFactory: () => T): DefaultResourceToken<T>;
export function defineResource<T>(name: string): ResourceToken<T>;
export function defineResource<T>(name: string, defaultFactory?: () => T): ResourceToken<T> {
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

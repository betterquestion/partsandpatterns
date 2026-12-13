import { defineResource, type ExclusiveReadonly, type ResourceToken, type World } from "../ecs/index.ts";

export class State<T extends string = string> {
  private _current: T;

  constructor(initial: T) {
    this._current = initial;
  }

  get current(): T {
    return this._current;
  }

  _setCurrent(next: T): void {
    this._current = next;
  }
}

export class NextState<T extends string = string> {
  private _pending: T | undefined = undefined;

  get pending(): T | undefined {
    return this._pending;
  }

  set(next: T): void {
    this._pending = next;
  }

  _take(): T | undefined {
    const value = this._pending;
    this._pending = undefined;
    return value;
  }
}

export type ReadonlyState<T extends string = string> = ExclusiveReadonly<State<T>, "_setCurrent">;

export interface StateDef<T extends string = string> {
  readonly __kind: "state",
  readonly name: string,
  readonly initial: T,
  readonly currentToken: ResourceToken<State<T>, ReadonlyState<T>>,
  readonly nextToken: ResourceToken<NextState<T>, NextState<T>>
}

export function state<T extends string>(name: string, initial: T): StateDef<T> {
  return {
    __kind: "state",
    name,
    initial,
    currentToken: defineResource<State<T>, ReadonlyState<T>>(`State<${name}>`),
    nextToken: defineResource<NextState<T>, NextState<T>>(`NextState<${name}>`)
  };
}

const RUN_CONDITION_SIGNATURE = Symbol("partsandpatterns.runConditionSignature");

interface TaggedRunCondition {
  (world: World): boolean,
  [RUN_CONDITION_SIGNATURE]?: string
}

export type RunCondition = (world: World) => boolean;

function tagRunCondition(fn: RunCondition, signature: string): RunCondition {
  (fn as TaggedRunCondition)[RUN_CONDITION_SIGNATURE] = signature;
  return fn;
}

export function getRunConditionSignature(condition: RunCondition): string {
  const tagged = (condition as TaggedRunCondition)[RUN_CONDITION_SIGNATURE];
  if(tagged !== undefined) return tagged;
  return `fn:${condition.toString()}`;
}

export function inState<T extends string>(stateDef: StateDef<T>, value: T): RunCondition {
  return tagRunCondition(world => {
    const current = world.getResource(stateDef.currentToken);
    return current !== undefined && current.current === value;
  }, `inState(${stateDef.currentToken.id},${JSON.stringify(value)})`);
}

export function notInState<T extends string>(stateDef: StateDef<T>, value: T): RunCondition {
  return tagRunCondition(world => {
    const current = world.getResource(stateDef.currentToken);
    return current === undefined || current.current !== value;
  }, `notInState(${stateDef.currentToken.id},${JSON.stringify(value)})`);
}

export function whenNot(condition: RunCondition): RunCondition {
  return tagRunCondition(
    world => !condition(world),
    `whenNot(${getRunConditionSignature(condition)})`
  );
}

export function whenAny(...conditions: readonly RunCondition[]): RunCondition {
  return tagRunCondition(world => {
    for(let i = 0; i < conditions.length; i++) {
      if(conditions[i]!(world)) return true;
    }
    return false;
  }, `whenAny(${conditions.map(getRunConditionSignature).join(",")})`);
}

export function whenAll(...conditions: readonly RunCondition[]): RunCondition {
  return tagRunCondition(world => {
    for(let i = 0; i < conditions.length; i++) {
      if(!conditions[i]!(world)) return false;
    }
    return true;
  }, `whenAll(${conditions.map(getRunConditionSignature).join(",")})`);
}

export function currentState<T extends string>(stateDef: StateDef<T>): ResourceToken<State<T>, ReadonlyState<T>> {
  return stateDef.currentToken;
}

export function nextState<T extends string>(stateDef: StateDef<T>): ResourceToken<NextState<T>, NextState<T>> {
  return stateDef.nextToken;
}

import {
  Commands,
  isMutMarker,
  type CommandsToken,
  type MutMarker,
  type Query,
  type QueryDescriptor,
  type QueryShape,
  type ResourceToken
} from "../ecs/index.ts";
import type { EmitParam, EventReader, EventWriter, ReadParam } from "./events.ts";
import type { RunCondition, State, StateDef } from "./state.ts";

export type ScheduleKey = string;

export const PreStartup: ScheduleKey = "PreStartup";
export const Startup: ScheduleKey = "Startup";
export const PostStartup: ScheduleKey = "PostStartup";

export const First: ScheduleKey = "First";
export const PreUpdate: ScheduleKey = "PreUpdate";
export const FixedFirst: ScheduleKey = "FixedFirst";
export const FixedPreUpdate: ScheduleKey = "FixedPreUpdate";
export const FixedUpdate: ScheduleKey = "FixedUpdate";
export const FixedPostUpdate: ScheduleKey = "FixedPostUpdate";
export const FixedLast: ScheduleKey = "FixedLast";
export const Update: ScheduleKey = "Update";
export const PostUpdate: ScheduleKey = "PostUpdate";
export const Render: ScheduleKey = "Render";
export const Last: ScheduleKey = "Last";

export function OnEnter<T extends string>(stateDef: StateDef<T>, value: T): ScheduleKey {
  return `OnEnter:${stateDef.name}:${value}`;
}

export function OnExit<T extends string>(stateDef: StateDef<T>, value: T): ScheduleKey {
  return `OnExit:${stateDef.name}:${value}`;
}

export interface SystemSet {
  readonly __kind: "system-set",
  readonly id: number,
  readonly name: string
}

let nextSystemSetId = 1;

export function defineSystemSet(name: string): SystemSet {
  return {
    __kind: "system-set",
    id: nextSystemSetId++,
    name
  };
}

export interface LocalParam<T = unknown> {
  readonly __kind: "local",
  readonly init: () => T
}

export function local<T>(init: () => T): LocalParam<T> {
  return { __kind: "local", init };
}

export type SystemParamDescriptor =
  | ResourceToken<any>
  | MutMarker<ResourceToken<any>>
  | QueryDescriptor<any>
  | EmitParam<any>
  | ReadParam<any>
  | CommandsToken
  | typeof Commands
  | LocalParam<any>
  | StateDef<any>;

export type SystemParamsSchema = Record<string, SystemParamDescriptor>;

type ResolveParam<P> =
  P extends MutMarker<ResourceToken<infer R>>
    ? R
    : P extends ResourceToken<infer R>
      ? R
      : P extends QueryDescriptor<infer S>
        ? S extends QueryShape
          ? Query<S>
          : never
        : P extends EmitParam<infer E>
          ? EventWriter<E>
          : P extends ReadParam<infer E>
            ? EventReader<E>
            : P extends typeof Commands | CommandsToken
              ? Commands
              : P extends LocalParam<infer L>
                ? L
                : P extends StateDef<infer S>
                  ? State<S>
                  : never;

export type ResolvedSystemParams<P extends SystemParamsSchema> = {
  [K in keyof P]: ResolveParam<P[K]>
};

export type OrderingTarget = SystemDef<any> | SystemSet;

export interface SystemDef<P extends SystemParamsSchema = SystemParamsSchema> {
  readonly __kind: "system",
  readonly id: number,
  readonly name: string,
  readonly params: P,
  readonly run: (resolved: ResolvedSystemParams<P>) => void,
  readonly beforeTargets: readonly OrderingTarget[],
  readonly afterTargets: readonly OrderingTarget[],
  readonly sets: readonly SystemSet[],
  readonly conditions: readonly RunCondition[],
  named(name: string): SystemDef<P>,
  before(...targets: OrderingTarget[]): SystemDef<P>,
  after(...targets: OrderingTarget[]): SystemDef<P>,
  inSet(...sets: SystemSet[]): SystemDef<P>,
  runIf(condition: RunCondition): SystemDef<P>
}

let nextSystemId = 1;

function makeSystemDef<P extends SystemParamsSchema>(
  id: number,
  name: string,
  params: P,
  run: (resolved: ResolvedSystemParams<P>) => void,
  beforeTargets: readonly OrderingTarget[],
  afterTargets: readonly OrderingTarget[],
  sets: readonly SystemSet[],
  conditions: readonly RunCondition[]
): SystemDef<P> {
  return {
    __kind: "system",
    id,
    name,
    params,
    run,
    beforeTargets,
    afterTargets,
    sets,
    conditions,
    named(nextName: string) {
      return makeSystemDef(id, nextName, params, run, beforeTargets, afterTargets, sets, conditions);
    },
    before(...targets: OrderingTarget[]) {
      return makeSystemDef(id, name, params, run, [...beforeTargets, ...targets], afterTargets, sets, conditions);
    },
    after(...targets: OrderingTarget[]) {
      return makeSystemDef(id, name, params, run, beforeTargets, [...afterTargets, ...targets], sets, conditions);
    },
    inSet(...nextSets: SystemSet[]) {
      return makeSystemDef(id, name, params, run, beforeTargets, afterTargets, [...sets, ...nextSets], conditions);
    },
    runIf(condition: RunCondition) {
      return makeSystemDef(id, name, params, run, beforeTargets, afterTargets, sets, [...conditions, condition]);
    }
  };
}

export function system<P extends SystemParamsSchema>(
  params: P,
  run: (resolved: ResolvedSystemParams<P>) => void
): SystemDef<P> {
  const id = nextSystemId++;
  const inferredName = run.name || `System#${id}`;
  return makeSystemDef(id, inferredName, params, run, [], [], [], []);
}

export interface SystemAccess {
  readonly componentReads: ReadonlySet<number>,
  readonly componentWrites: ReadonlySet<number>,
  readonly resourceReads: ReadonlySet<number>,
  readonly resourceWrites: ReadonlySet<number>,
  readonly requiredResources: ReadonlyArray<ResourceToken<any>>
}

export function analyzeSystemAccess(sys: SystemDef<any>): SystemAccess {
  const componentReads = new Set<number>();
  const componentWrites = new Set<number>();
  const resourceReads = new Set<number>();
  const resourceWrites = new Set<number>();
  const requiredResources: Array<ResourceToken<any>> = [];

  for(const rawDesc of Object.values(sys.params)) {
    const desc = rawDesc as SystemParamDescriptor;
    if(typeof desc === "function") continue;
    if(isMutMarker(desc)) {
      const target = desc.target as ResourceToken<any>;
      if(target.__kind === "resource") {
        resourceWrites.add(target.id);
        requiredResources.push(target);
      }
      continue;
    }
    switch(desc.__kind) {
      case "resource":
        resourceReads.add(desc.id);
        requiredResources.push(desc);
        break;
      case "query":
        for(const id of desc.reads) componentReads.add(id);
        for(const id of desc.writes) componentWrites.add(id);
        break;
      case "emit":
        resourceWrites.add(desc.event.resourceToken.id);
        requiredResources.push(desc.event.resourceToken);
        break;
      case "read":
        resourceReads.add(desc.event.resourceToken.id);
        requiredResources.push(desc.event.resourceToken);
        break;
      case "state":
        resourceReads.add(desc.currentToken.id);
        requiredResources.push(desc.currentToken);
        break;
      case "commands":
      case "local":
        break;
    }
  }

  return {
    componentReads,
    componentWrites,
    resourceReads,
    resourceWrites,
    requiredResources
  };
}

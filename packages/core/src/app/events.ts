import { defineResource, type ResourceToken } from "../ecs/index.ts";

export interface EventToken<T = unknown> {
  readonly __kind: "event",
  readonly id: number,
  readonly name: string,
  readonly resourceToken: ResourceToken<Events<T>>,
  readonly __type?: T
}

interface EventEnvelope<T> {
  readonly seq: number,
  readonly data: T
}

export class Events<T = unknown> {
  private previous: Array<EventEnvelope<T>> = [];
  private current: Array<EventEnvelope<T>> = [];
  private nextSeq = 1;

  send(data: T): void {
    this.current.push({ seq: this.nextSeq++, data });
  }

  _readSince(lastSeq: number): { items: T[], nextCursor: number } {
    const items: T[] = [];
    let cursor = lastSeq;
    for(let i = 0; i < this.previous.length; i++) {
      const env = this.previous[i]!;
      if(env.seq > cursor) {
        items.push(env.data);
        cursor = env.seq;
      }
    }
    for(let i = 0; i < this.current.length; i++) {
      const env = this.current[i]!;
      if(env.seq > cursor) {
        items.push(env.data);
        cursor = env.seq;
      }
    }
    return { items, nextCursor: cursor };
  }

  swapBuffers(): void {
    this.previous = this.current;
    this.current = [];
  }

  clear(): void {
    this.previous = [];
    this.current = [];
  }
}

export class EventWriter<T = unknown> {
  private readonly store: Events<T>;

  constructor(store: Events<T>) {
    this.store = store;
  }

  send(data: T): void {
    this.store.send(data);
  }

  emit(data: T): void {
    this.store.send(data);
  }
}

export class EventReader<T = unknown> implements Iterable<T> {
  private readonly store: Events<T>;
  private cursorSeq = 0;

  constructor(store: Events<T>) {
    this.store = store;
  }

  read(): T[] {
    const { items, nextCursor } = this.store._readSince(this.cursorSeq);
    this.cursorSeq = nextCursor;
    return items;
  }

  isEmpty(): boolean {
    const { items } = this.store._readSince(this.cursorSeq);
    return items.length === 0;
  }

  [Symbol.iterator](): IterableIterator<T> {
    return this.read()[Symbol.iterator]();
  }
}

let nextEventId = 1;

export function defineEvent<T>(name: string): EventToken<T> {
  const id = nextEventId++;
  const resourceToken = defineResource<Events<T>, Events<T>>(`Events<${name}>`, () => new Events<T>());
  return {
    __kind: "event",
    id,
    name,
    resourceToken
  };
}

export interface EmitParam<T = unknown> {
  readonly __kind: "emit",
  readonly event: EventToken<T>
}

export interface ReadParam<T = unknown> {
  readonly __kind: "read",
  readonly event: EventToken<T>
}

export function emit<T>(event: EventToken<T>): EmitParam<T> {
  return { __kind: "emit", event };
}

export function read<T>(event: EventToken<T>): ReadParam<T> {
  return { __kind: "read", event };
}

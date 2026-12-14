import type { FrameObserver } from "../app/index.ts";
import type { Entity } from "../ecs/index.ts";
import type { ExtractedCamera, RenderBackend, RenderFramePacket, RenderStatsData } from "./gpu.ts";

export interface RenderNode {
  readonly name: string,
  readonly before?: readonly string[],
  readonly after?: readonly string[],
  run(packet: RenderFramePacket, backend: RenderBackend, stats: RenderStatsData): void
}

type Edge<T> = readonly [before: T, after: T];

/** Pick the earliest ready pass so existing insertion and camera order break ties. */
function schedule<T>(keys: readonly T[], edges: ReadonlyArray<Edge<T>>) {
  const outgoing = new Map<T, T[]>();
  const waiting = new Map<T, number>();
  for(const key of keys) {
    if(waiting.has(key)) throw new Error("Duplicate render pass: " + key);
    waiting.set(key, 0);
    outgoing.set(key, []);
  }
  for(const [from, to] of edges) {
    if(!waiting.has(from) || !waiting.has(to)) throw new Error("Unknown render dependency: " + from + " -> " + to);
    outgoing.get(from)!.push(to);
    waiting.set(to, waiting.get(to)! + 1);
  }
  const ordered: T[] = [];
  while(waiting.size) {
    const ready = keys.find(key => waiting.get(key) === 0);
    if(ready === undefined) throw new Error("Render graph cycle involving " + [...waiting.keys()].join(", "));
    waiting.delete(ready);
    ordered.push(ready);
    for(const next of outgoing.get(ready)!) waiting.set(next, waiting.get(next)! - 1);
  }
  return ordered;
}

export class RenderGraph {
  private readonly nodes: RenderNode[] = [];
  private compiled?: RenderNode[];
  private cameraEdges: Array<Edge<Entity>> = [];

  addNode(node: RenderNode): this {
    this.nodes.push(node);
    this.compiled = undefined;
    return this;
  }

  insertBefore(targetName: string, node: RenderNode): this {
    const idx = this.nodes.findIndex(n => n.name === targetName);
    if(idx === -1) return this.addNode(node);
    this.nodes.splice(idx, 0, node);
    this.compiled = undefined;
    return this;
  }

  /** Replace the camera constraints. Each pair is [producer, consumer]. */
  setCameraDependencies(edges: ReadonlyArray<Edge<Entity>>): this {
    const ids = new Set<Entity>();
    const next: Array<Edge<Entity>> = [];
    for(const [from, to] of edges) {
      ids.add(from);
      ids.add(to);
      next.push([from, to]);
    }
    // Validate the whole graph before replacing a working configuration.
    schedule([...ids], next);
    this.cameraEdges = next;
    return this;
  }

  /** Resolve active cameras before culling so frusta and draw lists stay paired. */
  orderCameras(cameras: ExtractedCamera[]) {
    cameras.sort((a, b) => a.order - b.order);
    if(!this.cameraEdges.length || cameras.length < 2) return;
    const byEntity = new Map<Entity, ExtractedCamera>();
    for(const camera of cameras) {
      if(camera.entity === undefined) throw new Error("Camera dependency requires an entity");
      if(byEntity.has(camera.entity)) throw new Error("Ambiguous camera entity: " + camera.entity);
      byEntity.set(camera.entity, camera);
    }
    const active = this.cameraEdges.filter(([from, to]) => byEntity.has(from) && byEntity.has(to));
    if(!active.length) return;
    const ordered = schedule([...byEntity.keys()], active);
    for(let i = 0; i < ordered.length; i++) cameras[i] = byEntity.get(ordered[i]!)!;
  }

  private plan() {
    if(this.compiled) return this.compiled;
    const nodes = new Map<string, RenderNode>();
    const edges: Array<Edge<string>> = [];
    for(const node of this.nodes) {
      if(!node.name || nodes.has(node.name)) throw new Error("Invalid or duplicate render node: " + node.name);
      nodes.set(node.name, node);
      for(const before of node.before ?? []) edges.push([node.name, before]);
      for(const after of node.after ?? []) edges.push([after, node.name]);
    }
    this.compiled = schedule([...nodes.keys()], edges).map(name => nodes.get(name)!);
    return this.compiled;
  }

  nodeNames(): readonly string[] {
    return this.plan().map(n => n.name);
  }

  execute(packet: RenderFramePacket, backend: RenderBackend, stats: RenderStatsData, observer?: FrameObserver): void {
    // Resolve before running any callbacks. Changes made during execution take effect next frame.
    for(const node of this.plan()) {
      const start = observer?.now();
      try {
        node.run(packet, backend, stats);
      } finally {
        if(start !== undefined) observer!.record("render", node.name, start);
      }
    }
  }
}

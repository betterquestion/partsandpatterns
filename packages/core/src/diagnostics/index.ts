import { Fibers, Last, Feature, system, type Game } from "../app/index.ts";
import { defineResource, mut } from "../ecs/index.ts";
import { Color, Vec3, type Vec3Like } from "../math/index.ts";
import { GizmoSourceResource, RenderStats, type GizmoVertexSource } from "../render/index.ts";
import { FixedTime, RealTime } from "../time/index.ts";

function rx(v: Vec3Like): number { return Array.isArray(v) ? v[0] : (v as { x: number }).x; }
function ry(v: Vec3Like): number { return Array.isArray(v) ? v[1] : (v as { y: number }).y; }
function rz(v: Vec3Like): number { return Array.isArray(v) ? v[2] : (v as { z: number }).z; }

/** Immediate-mode 3D debug drawing buffer (`[x, y, z, r, g, b, a]` per line endpoint). */
export class GizmosDrawer implements GizmoVertexSource {
  private readonly data: number[] = [];

  get segmentCount(): number {
    return Math.floor(this.data.length / 14);
  }

  line(a: Vec3Like, b: Vec3Like, color: Color = Color.white()): this {
    this.data.push(
      rx(a), ry(a), rz(a), color.r, color.g, color.b, color.a,
      rx(b), ry(b), rz(b), color.r, color.g, color.b, color.a
    );
    return this;
  }

  ray(origin: Vec3Like, dir: Vec3Like, length = 1, color: Color = Color.hex(0xfacc15)): this {
    const ox = rx(origin);
    const oy = ry(origin);
    const oz = rz(origin);
    const d = Vec3.from(dir).normalize().scale(length);
    return this.line([ox, oy, oz], [ox + d.x, oy + d.y, oz + d.z], color);
  }

  axes(origin: Vec3Like = [0, 0, 0], size = 1): this {
    const ox = rx(origin);
    const oy = ry(origin);
    const oz = rz(origin);
    this.line([ox, oy, oz], [ox + size, oy, oz], Color.linear(1, 0.15, 0.15, 1));
    this.line([ox, oy, oz], [ox, oy + size, oz], Color.linear(0.15, 1, 0.15, 1));
    this.line([ox, oy, oz], [ox, oy, oz + size], Color.linear(0.2, 0.45, 1, 1));
    return this;
  }

  box(center: Vec3Like, halfExtents: Vec3Like, color: Color = Color.hex(0x22c55e)): this {
    const cx = rx(center), cy = ry(center), cz = rz(center);
    const hx = rx(halfExtents), hy = ry(halfExtents), hz = rz(halfExtents);
    const x0 = cx - hx, x1 = cx + hx;
    const y0 = cy - hy, y1 = cy + hy;
    const z0 = cz - hz, z1 = cz + hz;

    // Bottom rectangle
    this.line([x0, y0, z0], [x1, y0, z0], color);
    this.line([x1, y0, z0], [x1, y0, z1], color);
    this.line([x1, y0, z1], [x0, y0, z1], color);
    this.line([x0, y0, z1], [x0, y0, z0], color);
    // Top rectangle
    this.line([x0, y1, z0], [x1, y1, z0], color);
    this.line([x1, y1, z0], [x1, y1, z1], color);
    this.line([x1, y1, z1], [x0, y1, z1], color);
    this.line([x0, y1, z1], [x0, y1, z0], color);
    // Verticals
    this.line([x0, y0, z0], [x0, y1, z0], color);
    this.line([x1, y0, z0], [x1, y1, z0], color);
    this.line([x1, y0, z1], [x1, y1, z1], color);
    this.line([x0, y0, z1], [x0, y1, z1], color);
    return this;
  }

  rect(center: Vec3Like, width: number, height: number, color: Color = Color.white()): this {
    const cx = rx(center), cy = ry(center), cz = rz(center);
    const hw = width * 0.5, hh = height * 0.5;
    this.line([cx - hw, cy - hh, cz], [cx + hw, cy - hh, cz], color);
    this.line([cx + hw, cy - hh, cz], [cx + hw, cy + hh, cz], color);
    this.line([cx + hw, cy + hh, cz], [cx - hw, cy + hh, cz], color);
    this.line([cx - hw, cy + hh, cz], [cx - hw, cy - hh, cz], color);
    return this;
  }

  circle(center: Vec3Like, radius: number, color: Color = Color.white(), segments = 24): this {
    const cx = rx(center), cy = ry(center), cz = rz(center);
    const step = (Math.PI * 2) / segments;
    for(let i = 0; i < segments; i++) {
      const a0 = i * step;
      const a1 = (i + 1) * step;
      this.line(
        [cx + Math.cos(a0) * radius, cy, cz + Math.sin(a0) * radius],
        [cx + Math.cos(a1) * radius, cy, cz + Math.sin(a1) * radius],
        color
      );
    }
    return this;
  }

  sphere(center: Vec3Like, radius: number, color: Color = Color.white(), segments = 24): this {
    const cx = rx(center), cy = ry(center), cz = rz(center);
    const step = (Math.PI * 2) / segments;
    for(let i = 0; i < segments; i++) {
      const a0 = i * step;
      const a1 = (i + 1) * step;
      const c0 = Math.cos(a0) * radius, s0 = Math.sin(a0) * radius;
      const c1 = Math.cos(a1) * radius, s1 = Math.sin(a1) * radius;
      // XZ ring
      this.line([cx + c0, cy, cz + s0], [cx + c1, cy, cz + s1], color);
      // XY ring
      this.line([cx + c0, cy + s0, cz], [cx + c1, cy + s1, cz], color);
      // YZ ring
      this.line([cx, cy + c0, cz + s0], [cx, cy + c1, cz + s1], color);
    }
    return this;
  }

  drainVertices(): Float32Array {
    if(this.data.length === 0) return new Float32Array(0);
    const out = new Float32Array(this.data);
    this.data.length = 0;
    return out;
  }

  clear(): void {
    this.data.length = 0;
  }
}

export interface DiagnosticsSnapshot {
  fps: number,
  frameTimeMs: number,
  fixedTicksPerFrame: number,
  entityCount: number,
  archetypeCount: number,
  drawCalls: number,
  triangles: number,
  activeFibers: number
}

export const Gizmos = defineResource<GizmosDrawer, GizmosDrawer>("Gizmos", () => new GizmosDrawer());
export type Gizmos = GizmosDrawer;

export const Diagnostics = defineResource<DiagnosticsSnapshot>("Diagnostics", () => ({
  fps: 0,
  frameTimeMs: 0,
  fixedTicksPerFrame: 0,
  entityCount: 0,
  archetypeCount: 0,
  drawCalls: 0,
  triangles: 0,
  activeFibers: 0
}));
export type Diagnostics = Readonly<DiagnosticsSnapshot>;

export class DiagnosticsFeature extends Feature {
  build(game: Game): void {
    const gizmos = new GizmosDrawer();
    game.insertResource(Gizmos, gizmos);
    game.insertResource(GizmoSourceResource, gizmos);
    game.insertResource(Diagnostics);
    if(!game.world.hasResource(RenderStats)) {
      game.insertResource(RenderStats);
    }

    let prevFixedTick = 0;
    game.addSystem(
      Last,
      system(
        {
          real: RealTime,
          fixed: FixedTime,
          fibers: Fibers,
          renderStats: RenderStats,
          diag: mut(Diagnostics)
        },
        ({ real, fixed, fibers, renderStats, diag }) => {
          diag.frameTimeMs = real.delta * 1000;
          diag.fps = real.delta > 0 ? 1 / real.delta : 0;
          diag.fixedTicksPerFrame = fixed.tick - prevFixedTick;
          prevFixedTick = fixed.tick;
          diag.entityCount = game.world.entityCount;
          diag.archetypeCount = game.world.archetypeCount;
          diag.drawCalls = renderStats.drawCalls;
          diag.triangles = renderStats.triangles;
          diag.activeFibers = fibers.activeCount;
        }
      ).named("DiagnosticsFeature::update")
    );
  }
}

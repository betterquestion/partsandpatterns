import {
  defineEvent,
  defineSystemSet,
  emit,
  Feature,
  FixedPostUpdate,
  FixedPreUpdate,
  system,
  Update,
  type Game
} from "partsandpatterns/app";
import { bool, Component, defineResource, f32, managed, mut, query, u32, vec2, type Entity } from "partsandpatterns/ecs";
import { Quat, Vec2, Vec3 } from "partsandpatterns/math";
import { getNativeHostGlobal } from "partsandpatterns/platform";
import { FixedTime } from "partsandpatterns/time";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import {
  HeadlessPhysics2DBackend,
  NativeBox2DBackend,
  type BodyType2D,
  type Physics2DBackend,
  type RaycastHit2D,
  type ShapeKind2D
} from "./backend.ts";

export type { BodyType2D, RaycastHit2D, ShapeKind2D };

export const RigidBody2D = Component.Struct(
  "RigidBody2D",
  {
    type: managed<BodyType2D>(() => "dynamic"),
    fixedRotation: bool(false),
    linearDamping: f32(0),
    angularDamping: f32(0),
    gravityScale: f32(1)
  },
  {
    requires: [() => Transform(), () => LinearVelocity2D(), () => AngularVelocity2D()]
  }
);

export const Collider2D = Component.Struct(
  "Collider2D",
  {
    shape: managed<ShapeKind2D>(() => "box"),
    /** Half-width for box, radius for circle/capsule. */
    p0: f32(0.5),
    /** Half-height for box/capsule (unused for circle). */
    p1: f32(0.5),
    density: f32(1)
  },
  {
    requires: [() => Friction2D(), () => Restitution2D(), () => CollisionLayers2D()]
  }
);

export const LinearVelocity2D = Component.Struct("LinearVelocity2D", {
  value: vec2(0, 0)
});

export const AngularVelocity2D = Component.Struct("AngularVelocity2D", {
  value: f32(0)
});

export const Friction2D = Component.Struct("Friction2D", {
  value: f32(0.5)
});

export const Restitution2D = Component.Struct("Restitution2D", {
  value: f32(0)
});

export const CollisionLayers2D = Component.Struct("CollisionLayers2D", {
  category: u32(0xffffffff),
  mask: u32(0xffffffff)
});

export const Sensor2D = Component.Tag("Sensor2D");

export interface CollisionEvent2D {
  readonly a: Entity,
  readonly b: Entity
}

export interface SensorEvent2D {
  readonly sensor: Entity,
  readonly visitor: Entity
}

export const CollisionStarted2D = defineEvent<CollisionEvent2D>("CollisionStarted2D");
export const CollisionEnded2D = defineEvent<CollisionEvent2D>("CollisionEnded2D");
export const SensorEntered2D = defineEvent<SensorEvent2D>("SensorEntered2D");
export const SensorExited2D = defineEvent<SensorEvent2D>("SensorExited2D");

interface BodyRecord2D {
  readonly handle: number,
  readonly entity: Entity,
  prevX: number,
  prevY: number,
  prevAngle: number,
  currX: number,
  currY: number,
  currAngle: number,
  lastSyncedX: number,
  lastSyncedY: number,
  lastSyncedVx: number,
  lastSyncedVy: number
}

export class PhysicsWorld2D {
  readonly backend: Physics2DBackend;
  readonly entityToBody = new Map<Entity, BodyRecord2D>();
  readonly handleToBody = new Map<number, BodyRecord2D>();
  readonly pendingImpulses: Array<{ readonly entity: Entity, readonly ix: number, readonly iy: number }> = [];
  readonly interpolate: boolean;
  readonly subSteps: number;

  constructor(backend: Physics2DBackend, options: { readonly interpolate: boolean, readonly subSteps: number }) {
    this.backend = backend;
    this.interpolate = options.interpolate;
    this.subSteps = options.subSteps;
  }

  get backendName(): "box2d" | "headless" {
    return this.backend.kind;
  }

  raycast(
    origin: Vec2 | readonly [number, number],
    direction: Vec2 | readonly [number, number],
    maxDist: number,
    maskBits = 0xffffffff
  ): RaycastHit2D | null {
    const ox = Array.isArray(origin) ? origin[0]! : (origin as Vec2).x;
    const oy = Array.isArray(origin) ? origin[1]! : (origin as Vec2).y;
    const dx = Array.isArray(direction) ? direction[0]! : (direction as Vec2).x;
    const dy = Array.isArray(direction) ? direction[1]! : (direction as Vec2).y;
    return this.backend.raycast(ox, oy, dx, dy, maxDist, maskBits);
  }

  overlapPoint(point: Vec2 | readonly [number, number], maskBits = 0xffffffff): Entity[] {
    const px = Array.isArray(point) ? point[0]! : (point as Vec2).x;
    const py = Array.isArray(point) ? point[1]! : (point as Vec2).y;
    return this.backend.overlapPoint(px, py, maskBits);
  }

  applyImpulse(entity: Entity, ix: number, iy: number): void {
    this.pendingImpulses.push({ entity, ix, iy });
  }
}

export const SpatialQuery2D = defineResource<PhysicsWorld2D, PhysicsWorld2D>("SpatialQuery2D");
export type SpatialQuery2D = PhysicsWorld2D;

export const Physics2DSet = defineSystemSet("Physics2DSet");

export interface Physics2DFeatureOptions {
  readonly gravity?: readonly [number, number],
  readonly subSteps?: number,
  readonly interpolate?: boolean,
  readonly forceHeadless?: boolean
}

function quatToAngleZ(qx: number, qy: number, qz: number, qw: number): number {
  const sinyCosp = 2 * (qw * qz + qx * qy);
  const cosyCosp = 1 - 2 * (qy * qy + qz * qz);
  return Math.atan2(sinyCosp, cosyCosp);
}

const zAxis = new Vec3(0, 0, 1);

export class Physics2DFeature extends Feature {
  static override readonly requires = [TransformFeature];
  private readonly options: Physics2DFeatureOptions;

  constructor(options: Physics2DFeatureOptions = {}) {
    super();
    this.options = options;
  }

  build(game: Game): void {
    const [gx, gy] = this.options.gravity ?? [0, -9.81];
    const host = getNativeHostGlobal();
    const backend: Physics2DBackend =
      !this.options.forceHeadless && host?.addons?.has("physics2d")
        ? new NativeBox2DBackend(host.addons, gx, gy)
        : new HeadlessPhysics2DBackend(gx, gy);

    const physicsWorld = new PhysicsWorld2D(backend, {
      interpolate: this.options.interpolate ?? true,
      subSteps: this.options.subSteps ?? 4
    });

    game
      .insertResource(SpatialQuery2D, physicsWorld)
      .addEvent(CollisionStarted2D)
      .addEvent(CollisionEnded2D)
      .addEvent(SensorEntered2D)
      .addEvent(SensorExited2D);

    const syncToPhysics = system(
      {
        physics: mut(SpatialQuery2D),
        bodies: query({
          tf: Transform,
          rb: RigidBody2D,
          col: Collider2D,
          vel: LinearVelocity2D,
          avel: AngularVelocity2D,
          fric: Friction2D,
          rest: Restitution2D,
          layers: CollisionLayers2D
        }),
        sensors: query({}).where(Sensor2D)
      },
      ({ physics, bodies, sensors }) => {
        const sensorSet = new Set<Entity>();
        for(const [e] of sensors) sensorSet.add(e);

        const seen = new Set<Entity>();
        for(const [entity, { tf, rb, col, vel, avel, fric, rest, layers }] of bodies) {
          seen.add(entity);
          let rec = physics.entityToBody.get(entity);
          if(!rec) {
            const angle = quatToAngleZ(tf.rotation.x, tf.rotation.y, tf.rotation.z, tf.rotation.w);
            const handle = physics.backend.createBody({
              entity,
              type: rb.type,
              x: tf.position.x,
              y: tf.position.y,
              angle,
              vx: vel.value.x,
              vy: vel.value.y,
              angularVelocity: avel.value,
              fixedRotation: rb.fixedRotation,
              linearDamping: rb.linearDamping,
              angularDamping: rb.angularDamping,
              gravityScale: rb.gravityScale,
              shapeKind: col.shape,
              p0: col.p0,
              p1: col.p1,
              friction: fric.value,
              restitution: rest.value,
              density: col.density,
              isSensor: sensorSet.has(entity),
              categoryBits: layers.category,
              maskBits: layers.mask
            });
            rec = {
              handle,
              entity,
              prevX: tf.position.x,
              prevY: tf.position.y,
              prevAngle: angle,
              currX: tf.position.x,
              currY: tf.position.y,
              currAngle: angle,
              lastSyncedX: tf.position.x,
              lastSyncedY: tf.position.y,
              lastSyncedVx: vel.value.x,
              lastSyncedVy: vel.value.y
            };
            physics.entityToBody.set(entity, rec);
            physics.handleToBody.set(handle, rec);
          } else {
            // Push user edits (kinematic moves or gameplay velocity overrides) into physics
            const vxChanged = Math.abs(vel.value.x - rec.lastSyncedVx) > 1e-5;
            const vyChanged = Math.abs(vel.value.y - rec.lastSyncedVy) > 1e-5;
            const posChanged =
              rb.type === "kinematic" &&
              (Math.abs(tf.position.x - rec.lastSyncedX) > 1e-5 || Math.abs(tf.position.y - rec.lastSyncedY) > 1e-5);
            if(vxChanged || vyChanged || posChanged) {
              const x = posChanged ? tf.position.x : rec.currX;
              const y = posChanged ? tf.position.y : rec.currY;
              const angle = posChanged
                ? quatToAngleZ(tf.rotation.x, tf.rotation.y, tf.rotation.z, tf.rotation.w)
                : rec.currAngle;
              physics.backend.setBodyState(rec.handle, x, y, angle, vel.value.x, vel.value.y, avel.value);
              rec.currX = x;
              rec.currY = y;
              rec.currAngle = angle;
              rec.lastSyncedX = x;
              rec.lastSyncedY = y;
              rec.lastSyncedVx = vel.value.x;
              rec.lastSyncedVy = vel.value.y;
            }
          }
        }

        // Clean up despawned / removed physics bodies
        for(const [entity, rec] of physics.entityToBody) {
          if(!seen.has(entity)) {
            physics.backend.destroyBody(rec.handle);
            physics.entityToBody.delete(entity);
            physics.handleToBody.delete(rec.handle);
          }
        }

        // Flush impulses after setBodyState so velocity overrides never clobber same-frame impulses
        if(physics.pendingImpulses.length > 0) {
          for(let i = 0; i < physics.pendingImpulses.length; i++) {
            const imp = physics.pendingImpulses[i]!;
            const rec = physics.entityToBody.get(imp.entity);
            if(rec) {
              physics.backend.applyImpulse(rec.handle, imp.ix, imp.iy);
            }
          }
          physics.pendingImpulses.length = 0;
        }
      }
    ).named("Physics2DFeature::syncToPhysics").inSet(Physics2DSet);

    const stepAndSyncBack = system(
      {
        fixed: FixedTime,
        physics: mut(SpatialQuery2D),
        bodies: query({
          tf: mut(Transform),
          vel: mut(LinearVelocity2D),
          avel: mut(AngularVelocity2D)
        }).where(RigidBody2D),
        onContactStart: emit(CollisionStarted2D),
        onContactEnd: emit(CollisionEnded2D),
        onSensorEnter: emit(SensorEntered2D),
        onSensorExit: emit(SensorExited2D)
      },
      ({ fixed, physics, bodies, onContactStart, onContactEnd, onSensorEnter, onSensorExit }) => {
        for(const rec of physics.entityToBody.values()) {
          rec.prevX = rec.currX;
          rec.prevY = rec.currY;
          rec.prevAngle = rec.currAngle;
        }

        const step = physics.backend.stepAndSync(fixed.dt, physics.subSteps);
        const syncedByEntity = new Map<Entity, { x: number, y: number, angle: number, vx: number, vy: number, avel: number }>();

        for(let i = 0; i < step.bodies.length; i++) {
          const b = step.bodies[i]!;
          const rec = physics.handleToBody.get(b.handle);
          if(!rec) continue;
          rec.currX = b.x;
          rec.currY = b.y;
          rec.currAngle = b.angle;
          rec.lastSyncedX = b.x;
          rec.lastSyncedY = b.y;
          rec.lastSyncedVx = b.vx;
          rec.lastSyncedVy = b.vy;
          syncedByEntity.set(rec.entity, {
            x: b.x,
            y: b.y,
            angle: b.angle,
            vx: b.vx,
            vy: b.vy,
            avel: b.angularVelocity
          });
        }

        for(const [entity, { tf, vel, avel }] of bodies) {
          const s = syncedByEntity.get(entity);
          if(!s) continue;
          tf.position.x = s.x;
          tf.position.y = s.y;
          const q = Quat.fromAxisAngle(zAxis, s.angle);
          tf.rotation.set(q.x, q.y, q.z, q.w);
          vel.value.set(s.vx, s.vy);
          avel.value = s.avel;
        }

        for(const p of step.contactBegins) onContactStart.send({ a: p.a, b: p.b });
        for(const p of step.contactEnds) onContactEnd.send({ a: p.a, b: p.b });
        for(const p of step.sensorBegins) onSensorEnter.send({ sensor: p.a, visitor: p.b });
        for(const p of step.sensorEnds) onSensorExit.send({ sensor: p.a, visitor: p.b });
      }
    ).named("Physics2DFeature::stepAndSyncBack").inSet(Physics2DSet);

    const interpolateTransforms = system(
      {
        fixed: FixedTime,
        physics: SpatialQuery2D,
        bodies: query({ tf: mut(Transform), rb: RigidBody2D })
      },
      ({ fixed, physics, bodies }) => {
        if(!physics.interpolate) return;
        const alpha = fixed.alpha;
        for(const [entity, { tf, rb }] of bodies) {
          if(rb.type === "static") continue;
          const rec = physics.entityToBody.get(entity);
          if(!rec) continue;
          tf.position.x = rec.prevX + (rec.currX - rec.prevX) * alpha;
          tf.position.y = rec.prevY + (rec.currY - rec.prevY) * alpha;
          const ang = rec.prevAngle + (rec.currAngle - rec.prevAngle) * alpha;
          const q = Quat.fromAxisAngle(zAxis, ang);
          tf.rotation.set(q.x, q.y, q.z, q.w);
        }
      }
    ).named("Physics2DFeature::interpolate");

    game
      .addSystem(FixedPreUpdate, syncToPhysics)
      .addSystem(FixedPostUpdate, stepAndSyncBack)
      .addSystem(Update, interpolateTransforms);
  }
}

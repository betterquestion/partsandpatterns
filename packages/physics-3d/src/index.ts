import {
  defineEvent,
  defineSystemSet,
  emit,
  Feature,
  FixedPostUpdate,
  system,
  Update,
  type Game
} from "partsandpatterns/app";
import { bool, Component, defineResource, f32, managed, mut, query, u32, vec3, type Entity } from "partsandpatterns/ecs";
import { Quat, Vec3 } from "partsandpatterns/math";
import { getNativeHostGlobal } from "partsandpatterns/platform";
import { FixedTime } from "partsandpatterns/time";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import {
  HeadlessPhysics3DBackend,
  NativeBox3DBackend,
  type BodyType3D,
  type Physics3DBackend,
  type RaycastHit3D,
  type ShapeKind3D
} from "./backend.ts";

export type { BodyType3D, RaycastHit3D, ShapeKind3D };

export const RigidBody3D = Component.Struct(
  "RigidBody3D",
  {
    type: managed<BodyType3D>(() => "dynamic"),
    lockRotation: bool(false),
    linearDamping: f32(0),
    angularDamping: f32(0),
    gravityScale: f32(1)
  },
  {
    requires: [() => Transform(), () => LinearVelocity3D(), () => AngularVelocity3D()]
  }
);

export const Collider3D = Component.Struct(
  "Collider3D",
  {
    shape: managed<ShapeKind3D>(() => "box"),
    /** Half-width for box, radius for sphere/capsule. */
    p0: f32(0.5),
    /** Half-height for box/capsule (unused for sphere). */
    p1: f32(0.5),
    /** Half-depth for box (unused for sphere/capsule). */
    p2: f32(0.5),
    density: f32(1)
  },
  {
    requires: [() => Friction3D(), () => Restitution3D(), () => CollisionLayers3D()]
  }
);

export const LinearVelocity3D = Component.Struct("LinearVelocity3D", {
  value: vec3(0, 0, 0)
});

export const AngularVelocity3D = Component.Struct("AngularVelocity3D", {
  value: vec3(0, 0, 0)
});

export const Friction3D = Component.Struct("Friction3D", {
  value: f32(0.5)
});

export const Restitution3D = Component.Struct("Restitution3D", {
  value: f32(0)
});

export const CollisionLayers3D = Component.Struct("CollisionLayers3D", {
  category: u32(0xffffffff),
  mask: u32(0xffffffff)
});

export const Sensor3D = Component.Tag("Sensor3D");

export interface CollisionEvent3D {
  readonly a: Entity,
  readonly b: Entity
}

export interface SensorEvent3D {
  readonly sensor: Entity,
  readonly visitor: Entity
}

export const CollisionStarted3D = defineEvent<CollisionEvent3D>("CollisionStarted3D");
export const CollisionEnded3D = defineEvent<CollisionEvent3D>("CollisionEnded3D");
export const SensorEntered3D = defineEvent<SensorEvent3D>("SensorEntered3D");
export const SensorExited3D = defineEvent<SensorEvent3D>("SensorExited3D");

interface BodyRecord3D {
  readonly handle: number,
  readonly entity: Entity,
  prevX: number,
  prevY: number,
  prevZ: number,
  prevQ: Quat,
  currX: number,
  currY: number,
  currZ: number,
  currQ: Quat,
  lastSyncedX: number,
  lastSyncedY: number,
  lastSyncedZ: number,
  lastSyncedQ: Quat,
  lastSyncedVx: number,
  lastSyncedVy: number,
  lastSyncedVz: number,
  lastSyncedAvx: number,
  lastSyncedAvy: number,
  lastSyncedAvz: number,
  bodyType: BodyType3D,
  lockRotation: boolean,
  linearDamping: number,
  angularDamping: number,
  gravityScale: number,
  shapeKind: ShapeKind3D,
  p0: number,
  p1: number,
  p2: number,
  density: number,
  friction: number,
  restitution: number,
  isSensor: boolean,
  categoryBits: number,
  maskBits: number
}

function quatChanged(
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  ref: Quat
): boolean {
  const len = Math.hypot(qx, qy, qz, qw);
  const inv = len > 1e-8 ? 1 / len : 1;
  const nx = len > 1e-8 ? qx * inv : 0;
  const ny = len > 1e-8 ? qy * inv : 0;
  const nz = len > 1e-8 ? qz * inv : 0;
  const nw = len > 1e-8 ? qw * inv : 1;
  const dot = Math.abs(nx * ref.x + ny * ref.y + nz * ref.z + nw * ref.w);
  return 1 - dot > 1e-6;
}

export class PhysicsWorld3D {
  readonly backend: Physics3DBackend;
  readonly entityToBody = new Map<Entity, BodyRecord3D>();
  readonly handleToBody = new Map<number, BodyRecord3D>();
  readonly pendingImpulses: Array<{ readonly entity: Entity, readonly ix: number, readonly iy: number, readonly iz: number }> = [];
  readonly pendingTeleports = new Map<Entity, readonly [number, number, number]>();
  readonly interpolate: boolean;
  readonly subSteps: number;
  private destroyed = false;

  constructor(backend: Physics3DBackend, options: { readonly interpolate: boolean, readonly subSteps: number }) {
    this.backend = backend;
    this.interpolate = options.interpolate;
    this.subSteps = options.subSteps;
  }

  get backendName(): "box3d" | "headless" {
    return this.backend.kind;
  }

  raycast(
    origin: Vec3 | readonly [number, number, number],
    direction: Vec3 | readonly [number, number, number],
    maxDist: number,
    maskBits = 0xffffffff,
    includeSensors = false
  ): RaycastHit3D | null {
    const ox = Array.isArray(origin) ? origin[0]! : (origin as Vec3).x;
    const oy = Array.isArray(origin) ? origin[1]! : (origin as Vec3).y;
    const oz = Array.isArray(origin) ? origin[2]! : (origin as Vec3).z;
    const dx = Array.isArray(direction) ? direction[0]! : (direction as Vec3).x;
    const dy = Array.isArray(direction) ? direction[1]! : (direction as Vec3).y;
    const dz = Array.isArray(direction) ? direction[2]! : (direction as Vec3).z;
    return this.backend.raycast(ox, oy, oz, dx, dy, dz, maxDist, maskBits, includeSensors);
  }

  overlapPoint(point: Vec3 | readonly [number, number, number], maskBits = 0xffffffff, includeSensors = false): Entity[] {
    const px = Array.isArray(point) ? point[0]! : (point as Vec3).x;
    const py = Array.isArray(point) ? point[1]! : (point as Vec3).y;
    const pz = Array.isArray(point) ? point[2]! : (point as Vec3).z;
    return this.backend.overlapPoint(px, py, pz, maskBits, includeSensors);
  }

  applyImpulse(entity: Entity, ix: number, iy: number, iz: number): void {
    this.pendingImpulses.push({ entity, ix, iy, iz });
  }

  /** Move a body on the next physics step using its ECS rotation and velocities. */
  teleport(entity: Entity, x: number, y: number, z: number): void {
    this.pendingTeleports.set(entity, [x, y, z]);
  }

  destroy(): void {
    if(this.destroyed) return;
    this.destroyed = true;
    this.entityToBody.clear();
    this.handleToBody.clear();
    this.pendingImpulses.length = 0;
    this.pendingTeleports.clear();
    this.backend.destroy();
  }
}

export const SpatialQuery3D = defineResource<PhysicsWorld3D, PhysicsWorld3D>("SpatialQuery3D");
export type SpatialQuery3D = PhysicsWorld3D;

export const Physics3DSet = defineSystemSet("Physics3DSet");

export interface Physics3DFeatureOptions {
  readonly gravity?: readonly [number, number, number],
  readonly subSteps?: number,
  readonly interpolate?: boolean,
  readonly forceHeadless?: boolean
}

export class Physics3DFeature extends Feature {
  static override readonly requires = [TransformFeature];
  private readonly options: Physics3DFeatureOptions;

  constructor(options: Physics3DFeatureOptions = {}) {
    super();
    this.options = options;
  }

  build(game: Game): void {
    const [gx, gy, gz] = this.options.gravity ?? [0, -9.81, 0];
    const host = getNativeHostGlobal();
    const backend: Physics3DBackend =
      !this.options.forceHeadless && host?.addons?.has("physics3d")
        ? new NativeBox3DBackend(host.addons, gx, gy, gz)
        : new HeadlessPhysics3DBackend(gx, gy, gz);

    const physicsWorld = new PhysicsWorld3D(backend, {
      interpolate: this.options.interpolate ?? true,
      subSteps: this.options.subSteps ?? 4
    });

    game
      .insertResource(SpatialQuery3D, physicsWorld)
      .addEvent(CollisionStarted3D)
      .addEvent(CollisionEnded3D)
      .addEvent(SensorEntered3D)
      .addEvent(SensorExited3D)
      .onDestroy(() => {
        physicsWorld.destroy();
      });

    const syncToPhysics = system(
      {
        physics: mut(SpatialQuery3D),
        bodies: query({
          tf: Transform,
          rb: RigidBody3D,
          col: Collider3D,
          vel: LinearVelocity3D,
          avel: AngularVelocity3D,
          fric: Friction3D,
          rest: Restitution3D,
          layers: CollisionLayers3D
        }),
        sensors: query({}).where(Sensor3D)
      },
      ({ physics, bodies, sensors }) => {
        const sensorSet = new Set<Entity>();
        for(const [e] of sensors) sensorSet.add(e);

        const seen = new Set<Entity>();
        for(const [entity, { tf, rb, col, vel, avel, fric, rest, layers }] of bodies) {
          seen.add(entity);
          const isSensor = sensorSet.has(entity);
          const teleport = physics.pendingTeleports.get(entity);
          let rec = physics.entityToBody.get(entity);
          if(!rec) {
            const px = teleport?.[0] ?? tf.position.x;
            const py = teleport?.[1] ?? tf.position.y;
            const pz = teleport?.[2] ?? tf.position.z;
            const q = new Quat(tf.rotation.x, tf.rotation.y, tf.rotation.z, tf.rotation.w);
            const qLen = Math.hypot(q.x, q.y, q.z, q.w);
            if(qLen > 1e-8) {
              q.set(q.x / qLen, q.y / qLen, q.z / qLen, q.w / qLen);
            } else {
              q.set(0, 0, 0, 1);
            }
            const handle = physics.backend.createBody({
              entity,
              type: rb.type,
              px,
              py,
              pz,
              qx: q.x,
              qy: q.y,
              qz: q.z,
              qw: q.w,
              vx: vel.value.x,
              vy: vel.value.y,
              vz: vel.value.z,
              avx: avel.value.x,
              avy: avel.value.y,
              avz: avel.value.z,
              lockRotation: rb.lockRotation,
              linearDamping: rb.linearDamping,
              angularDamping: rb.angularDamping,
              gravityScale: rb.gravityScale,
              shapeKind: col.shape,
              p0: col.p0,
              p1: col.p1,
              p2: col.p2,
              friction: fric.value,
              restitution: rest.value,
              density: col.density,
              isSensor,
              categoryBits: layers.category,
              maskBits: layers.mask
            });
            rec = {
              handle,
              entity,
              prevX: px,
              prevY: py,
              prevZ: pz,
              prevQ: q.clone(),
              currX: px,
              currY: py,
              currZ: pz,
              currQ: q.clone(),
              lastSyncedX: px,
              lastSyncedY: py,
              lastSyncedZ: pz,
              lastSyncedQ: q,
              lastSyncedVx: vel.value.x,
              lastSyncedVy: vel.value.y,
              lastSyncedVz: vel.value.z,
              lastSyncedAvx: avel.value.x,
              lastSyncedAvy: avel.value.y,
              lastSyncedAvz: avel.value.z,
              bodyType: rb.type,
              lockRotation: rb.lockRotation,
              linearDamping: rb.linearDamping,
              angularDamping: rb.angularDamping,
              gravityScale: rb.gravityScale,
              shapeKind: col.shape,
              p0: col.p0,
              p1: col.p1,
              p2: col.p2,
              density: col.density,
              friction: fric.value,
              restitution: rest.value,
              isSensor,
              categoryBits: layers.category >>> 0,
              maskBits: layers.mask >>> 0
            };
            physics.entityToBody.set(entity, rec);
            physics.handleToBody.set(handle, rec);
          } else {
            // Sync post-spawn body/collider/material/layer/sensor property changes
            const shapeChanged =
              col.shape !== rec.shapeKind ||
              Math.abs(col.p0 - rec.p0) > 1e-5 ||
              Math.abs(col.p1 - rec.p1) > 1e-5 ||
              Math.abs(col.p2 - rec.p2) > 1e-5 ||
              isSensor !== rec.isSensor;
            const propsChanged =
              shapeChanged ||
              rb.type !== rec.bodyType ||
              rb.lockRotation !== rec.lockRotation ||
              Math.abs(rb.linearDamping - rec.linearDamping) > 1e-5 ||
              Math.abs(rb.angularDamping - rec.angularDamping) > 1e-5 ||
              Math.abs(rb.gravityScale - rec.gravityScale) > 1e-5 ||
              Math.abs(col.density - rec.density) > 1e-5 ||
              Math.abs(fric.value - rec.friction) > 1e-5 ||
              Math.abs(rest.value - rec.restitution) > 1e-5 ||
              (layers.category >>> 0) !== rec.categoryBits ||
              (layers.mask >>> 0) !== rec.maskBits;

            if(propsChanged) {
              physics.backend.updateBody(rec.handle, {
                type: rb.type,
                lockRotation: rb.lockRotation,
                linearDamping: rb.linearDamping,
                angularDamping: rb.angularDamping,
                gravityScale: rb.gravityScale,
                shapeKind: col.shape,
                p0: col.p0,
                p1: col.p1,
                p2: col.p2,
                friction: fric.value,
                restitution: rest.value,
                density: col.density,
                isSensor,
                categoryBits: layers.category,
                maskBits: layers.mask,
                recreateShape: shapeChanged
              });
              rec.bodyType = rb.type;
              rec.lockRotation = rb.lockRotation;
              rec.linearDamping = rb.linearDamping;
              rec.angularDamping = rb.angularDamping;
              rec.gravityScale = rb.gravityScale;
              rec.shapeKind = col.shape;
              rec.p0 = col.p0;
              rec.p1 = col.p1;
              rec.p2 = col.p2;
              rec.density = col.density;
              rec.friction = fric.value;
              rec.restitution = rest.value;
              rec.isSensor = isSensor;
              rec.categoryBits = layers.category >>> 0;
              rec.maskBits = layers.mask >>> 0;
            }

            const velChanged =
              Math.abs(vel.value.x - rec.lastSyncedVx) > 1e-5 ||
              Math.abs(vel.value.y - rec.lastSyncedVy) > 1e-5 ||
              Math.abs(vel.value.z - rec.lastSyncedVz) > 1e-5;
            const avelChanged =
              Math.abs(avel.value.x - rec.lastSyncedAvx) > 1e-5 ||
              Math.abs(avel.value.y - rec.lastSyncedAvy) > 1e-5 ||
              Math.abs(avel.value.z - rec.lastSyncedAvz) > 1e-5;
            const isTransformDriven = rb.type === "kinematic" || rb.type === "static";
            const posChanged =
              teleport !== undefined ||
              (isTransformDriven &&
                (Math.abs(tf.position.x - rec.lastSyncedX) > 1e-5 ||
                  Math.abs(tf.position.y - rec.lastSyncedY) > 1e-5 ||
                  Math.abs(tf.position.z - rec.lastSyncedZ) > 1e-5));
            const rotChanged =
              isTransformDriven &&
              quatChanged(tf.rotation.x, tf.rotation.y, tf.rotation.z, tf.rotation.w, rec.lastSyncedQ);

            if(velChanged || avelChanged || posChanged || rotChanged) {
              const px = teleport?.[0] ?? (posChanged ? tf.position.x : rec.currX);
              const py = teleport?.[1] ?? (posChanged ? tf.position.y : rec.currY);
              const pz = teleport?.[2] ?? (posChanged ? tf.position.z : rec.currZ);
              let qx = posChanged || rotChanged ? tf.rotation.x : rec.currQ.x;
              let qy = posChanged || rotChanged ? tf.rotation.y : rec.currQ.y;
              let qz = posChanged || rotChanged ? tf.rotation.z : rec.currQ.z;
              let qw = posChanged || rotChanged ? tf.rotation.w : rec.currQ.w;
              const qLen = Math.hypot(qx, qy, qz, qw);
              if(qLen > 1e-8) {
                qx /= qLen;
                qy /= qLen;
                qz /= qLen;
                qw /= qLen;
              } else {
                qx = 0;
                qy = 0;
                qz = 0;
                qw = 1;
              }
              physics.backend.setBodyState(
                rec.handle,
                px,
                py,
                pz,
                qx,
                qy,
                qz,
                qw,
                vel.value.x,
                vel.value.y,
                vel.value.z,
                avel.value.x,
                avel.value.y,
                avel.value.z
              );
              if(teleport !== undefined) {
                rec.prevX = px;
                rec.prevY = py;
                rec.prevZ = pz;
                rec.prevQ.set(qx, qy, qz, qw);
              }
              rec.currX = px;
              rec.currY = py;
              rec.currZ = pz;
              rec.currQ.set(qx, qy, qz, qw);
              rec.lastSyncedX = px;
              rec.lastSyncedY = py;
              rec.lastSyncedZ = pz;
              rec.lastSyncedQ.set(qx, qy, qz, qw);
              rec.lastSyncedVx = vel.value.x;
              rec.lastSyncedVy = vel.value.y;
              rec.lastSyncedVz = vel.value.z;
              rec.lastSyncedAvx = avel.value.x;
              rec.lastSyncedAvy = avel.value.y;
              rec.lastSyncedAvz = avel.value.z;
            }
          }
        }
        physics.pendingTeleports.clear();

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
              physics.backend.applyImpulse(rec.handle, imp.ix, imp.iy, imp.iz);
            }
          }
          physics.pendingImpulses.length = 0;
        }
      }
    ).named("Physics3DFeature::syncToPhysics").inSet(Physics3DSet);

    const stepAndSyncBack = system(
      {
        fixed: FixedTime,
        physics: mut(SpatialQuery3D),
        bodies: query({
          tf: mut(Transform),
          vel: mut(LinearVelocity3D),
          avel: mut(AngularVelocity3D)
        }).where(RigidBody3D),
        onContactStart: emit(CollisionStarted3D),
        onContactEnd: emit(CollisionEnded3D),
        onSensorEnter: emit(SensorEntered3D),
        onSensorExit: emit(SensorExited3D)
      },
      ({ fixed, physics, bodies, onContactStart, onContactEnd, onSensorEnter, onSensorExit }) => {
        for(const rec of physics.entityToBody.values()) {
          rec.prevX = rec.currX;
          rec.prevY = rec.currY;
          rec.prevZ = rec.currZ;
          rec.prevQ.set(rec.currQ.x, rec.currQ.y, rec.currQ.z, rec.currQ.w);
        }

        const step = physics.backend.stepAndSync(fixed.dt, physics.subSteps);
        const syncedByEntity = new Map<Entity, {
          px: number,
          py: number,
          pz: number,
          qx: number,
          qy: number,
          qz: number,
          qw: number,
          vx: number,
          vy: number,
          vz: number,
          avx: number,
          avy: number,
          avz: number
        }>();

        for(let i = 0; i < step.bodies.length; i++) {
          const b = step.bodies[i]!;
          const rec = physics.handleToBody.get(b.handle);
          if(!rec) continue;
          rec.currX = b.px;
          rec.currY = b.py;
          rec.currZ = b.pz;
          rec.currQ.set(b.qx, b.qy, b.qz, b.qw);
          rec.lastSyncedX = b.px;
          rec.lastSyncedY = b.py;
          rec.lastSyncedZ = b.pz;
          rec.lastSyncedQ.set(b.qx, b.qy, b.qz, b.qw);
          rec.lastSyncedVx = b.vx;
          rec.lastSyncedVy = b.vy;
          rec.lastSyncedVz = b.vz;
          rec.lastSyncedAvx = b.avx;
          rec.lastSyncedAvy = b.avy;
          rec.lastSyncedAvz = b.avz;
          syncedByEntity.set(rec.entity, b);
        }

        for(const [entity, { tf, vel, avel }] of bodies) {
          const s = syncedByEntity.get(entity);
          if(!s) continue;
          tf.position.set(s.px, s.py, s.pz);
          tf.rotation.set(s.qx, s.qy, s.qz, s.qw);
          vel.value.set(s.vx, s.vy, s.vz);
          avel.value.set(s.avx, s.avy, s.avz);
        }

        for(const p of step.contactBegins) onContactStart.send({ a: p.a, b: p.b });
        for(const p of step.contactEnds) onContactEnd.send({ a: p.a, b: p.b });
        for(const p of step.sensorBegins) onSensorEnter.send({ sensor: p.a, visitor: p.b });
        for(const p of step.sensorEnds) onSensorExit.send({ sensor: p.a, visitor: p.b });
      }
    ).named("Physics3DFeature::stepAndSyncBack").inSet(Physics3DSet).after(syncToPhysics);

    const interpolateTransforms = system(
      {
        fixed: FixedTime,
        physics: SpatialQuery3D,
        bodies: query({ tf: mut(Transform), rb: RigidBody3D })
      },
      ({ fixed, physics, bodies }) => {
        if(!physics.interpolate) return;
        const alpha = fixed.alpha;
        for(const [entity, { tf, rb }] of bodies) {
          if(rb.type !== "dynamic" || physics.pendingTeleports.has(entity)) continue;
          const rec = physics.entityToBody.get(entity);
          if(!rec) continue;
          tf.position.set(
            rec.prevX + (rec.currX - rec.prevX) * alpha,
            rec.prevY + (rec.currY - rec.prevY) * alpha,
            rec.prevZ + (rec.currZ - rec.prevZ) * alpha
          );
          const q = rec.prevQ.slerp(rec.currQ, alpha);
          tf.rotation.set(q.x, q.y, q.z, q.w);
        }
      }
    ).named("Physics3DFeature::interpolate");

    game
      .addSystem(FixedPostUpdate, syncToPhysics)
      .addSystem(FixedPostUpdate, stepAndSyncBack)
      .addSystem(Update, interpolateTransforms);
  }
}

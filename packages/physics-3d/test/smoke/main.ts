// Run by scripts/smoke-addons.ts from the packed release. Prints "SMOKE OK" once it works.
import { createGame, Startup, system, Update } from "partsandpatterns/app";
import { Commands, query } from "partsandpatterns/ecs";
import { getNativeHostGlobal } from "partsandpatterns/platform";
import { Time } from "partsandpatterns/time";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import { Collider3D, Physics3DFeature, RigidBody3D } from "@partsandpatterns/physics-3d";

let done = false;

export default createGame()
  .use(TransformFeature)
  .use(new Physics3DFeature({ gravity: [0, -9.81, 0] }))
  .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
    // Without the plugin, the feature silently uses its simplified simulation.
    if(!getNativeHostGlobal()?.addons?.has("physics3d")) throw new Error("The native physics plugin is not loaded");
    commands.spawn(RigidBody3D({ type: "static" }), Collider3D({ p0: 10, p1: 0.5, p2: 10 }));
    commands.spawn(Transform.fromXYZ(0, 2, 0), RigidBody3D(), Collider3D({ shape: "sphere", p0: 0.5 }));
  }))
  .addSystem(Update, system({ time: Time, bodies: query({ body: RigidBody3D, transform: Transform }) }, ({ time, bodies }) => {
    if(done || time.elapsed < 1) return;
    done = true;
    const y = bodies.find(({ body }) => body.type === "dynamic")?.transform.position.y;
    if(y === undefined || Math.abs(y - 1) > 0.1) throw new Error(`The ball should rest at 1, not ${y}`);
    console.log("SMOKE OK");
  }));

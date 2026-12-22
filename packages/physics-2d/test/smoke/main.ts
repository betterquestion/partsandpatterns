// Run by scripts/smoke-addons.ts from the packed release. Prints "SMOKE OK" once it works.
import { createGame, Startup, system, Update } from "partsandpatterns/app";
import { Commands, query } from "partsandpatterns/ecs";
import { getNativeHostGlobal } from "partsandpatterns/platform";
import { Time } from "partsandpatterns/time";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import { Collider2D, Physics2DFeature, RigidBody2D } from "@partsandpatterns/physics-2d";

let done = false;

export default createGame()
  .use(TransformFeature)
  .use(new Physics2DFeature({ gravity: [0, -9.81] }))
  .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
    // Without the plugin, the feature silently uses its simplified simulation.
    if(!getNativeHostGlobal()?.addons?.has("physics2d")) throw new Error("The native physics plugin is not loaded");
    commands.spawn(RigidBody2D({ type: "static" }), Collider2D({ p0: 10, p1: 0.5 }));
    commands.spawn(Transform.fromXYZ(0, 2, 0), RigidBody2D(), Collider2D({ shape: "circle", p0: 0.5 }));
  }))
  .addSystem(Update, system({ time: Time, bodies: query({ body: RigidBody2D, transform: Transform }) }, ({ time, bodies }) => {
    if(done || time.elapsed < 1) return;
    done = true;
    const y = bodies.find(({ body }) => body.type === "dynamic")?.transform.position.y;
    if(y === undefined || Math.abs(y - 1) > 0.1) throw new Error(`The ball should rest at 1, not ${y}`);
    console.log("SMOKE OK");
  }));

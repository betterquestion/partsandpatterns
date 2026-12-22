// Run by scripts/smoke-addons.ts from the packed release. Prints "SMOKE OK" once it works.
import { createGame, DefaultFeatures, Startup, system, Update } from "partsandpatterns";
import { Commands, query } from "partsandpatterns/ecs";
import { Camera3D, camera3D } from "partsandpatterns/render";
import { Transform } from "partsandpatterns/transform";
import { Upscaler, Upscaling, UpscalingFeature } from "@partsandpatterns/upscaling";

let frame = 0;

export default createGame()
  .use(DefaultFeatures)
  .use(new UpscalingFeature({ quality: "quality" }))
  .addSystem(Startup, system({ commands: Commands, upscaling: Upscaling }, ({ commands, upscaling }) => {
    if(!upscaling.available().includes("fsr1")) throw new Error("The built-in upscaler is not available");
    commands.spawn(
      ...camera3D({ transform: Transform.fromXYZ(0, 4, 8).lookingAt(0, 0, 0) }),
      Upscaler({ method: "auto", quality: "quality" })
    );
  }))
  .addSystem(Update, system({ cameras: query({ camera: Camera3D }) }, ({ cameras }) => {
    if(++frame !== 10) return;
    const scale = cameras.first()?.camera.renderScale;
    if(!scale || Math.abs(scale - 2 / 3) > 0.01) throw new Error(`The camera should render at two thirds, not ${scale}`);
    console.log("SMOKE OK");
  }));

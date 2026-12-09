import { createGame } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetFeature } from "partsandpatterns/assets";
import { DiagnosticsFeature } from "partsandpatterns/diagnostics";
import { InputFeature } from "partsandpatterns/input";
import { RenderFeature } from "partsandpatterns/render";
import { TransformFeature } from "partsandpatterns/transform";
import { setupSolarSystem } from "./bodies.ts";
import { setupCamera } from "./camera.ts";
import { handleQuit, handleTimeControls } from "./controls.ts";
import { drawOrbitalGizmos } from "./gizmos.ts";
import { setupLighting } from "./lighting.ts";
import { updateOrbits } from "./orbits.ts";

export default createGame({ mode: "release" })
  .use(AssetFeature)
  .use(TransformFeature)
  .use(InputFeature)
  .use(RenderFeature)
  .use(DiagnosticsFeature)
  .addSystem(Schedule.Startup, setupLighting)
  .addSystem(Schedule.Startup, setupCamera)
  .addSystem(Schedule.Startup, setupSolarSystem)
  .addSystem(Schedule.Update, handleQuit)
  .addSystem(Schedule.Update, handleTimeControls)
  .addSystem(Schedule.Update, updateOrbits)
  .addSystem(Schedule.Update, drawOrbitalGizmos);

import { createGame } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetFeature } from "partsandpatterns/assets";
import { DiagnosticsFeature } from "partsandpatterns/diagnostics";
import { InputFeature } from "partsandpatterns/input";
import { RenderFeature } from "partsandpatterns/render";
import { TransformFeature } from "partsandpatterns/transform";
import { setupCamera, updateOrbitCamera } from "./camera.ts";
import { handleQuit } from "./controls.ts";
import { drawGizmos } from "./gizmos.ts";
import { setupLighting } from "./lighting.ts";
import { handleSpinBoost, rotateSpinners, setupScene } from "./scene.ts";

export default createGame({ mode: "release" })
  .use(AssetFeature)
  .use(TransformFeature)
  .use(InputFeature)
  .use(RenderFeature)
  .use(DiagnosticsFeature)
  .addSystem(Schedule.Startup, setupLighting)
  .addSystem(Schedule.Startup, setupCamera)
  .addSystem(Schedule.Startup, setupScene)
  .addSystem(Schedule.Update, handleQuit)
  .addSystem(Schedule.Update, handleSpinBoost)
  .addSystem(Schedule.Update, rotateSpinners)
  .addSystem(Schedule.Update, updateOrbitCamera)
  .addSystem(Schedule.Update, drawGizmos);

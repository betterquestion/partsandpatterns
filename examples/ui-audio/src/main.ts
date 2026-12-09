import { createGame } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetFeature } from "partsandpatterns/assets";
import { AudioFeature } from "partsandpatterns/audio";
import { DiagnosticsFeature } from "partsandpatterns/diagnostics";
import { InputFeature } from "partsandpatterns/input";
import { RenderFeature } from "partsandpatterns/render";
import { TransformFeature } from "partsandpatterns/transform";
import { UiFeature } from "partsandpatterns/ui";
import { setupAudioClips } from "./audio.ts";
import { setupCamera } from "./camera.ts";
import { handleQuit } from "./controls.ts";
import { drawBeaconGizmo } from "./gizmos.ts";
import { setupLighting } from "./lighting.ts";
import { rotateCubes, setupBeacon, setupCube, setupFloor, updateBeacons } from "./scene.ts";
import { DemoState } from "./state.ts";
import { handleButtonClicks, setupUi, updateButtonVisuals } from "./ui.ts";

export default createGame()
  .use(TransformFeature)
  .use(AssetFeature)
  .use(InputFeature)
  .use(RenderFeature)
  .use(AudioFeature)
  .use(UiFeature)
  .use(DiagnosticsFeature)
  .insertResource(DemoState)
  .addSystem(Schedule.Startup, setupAudioClips)
  .addSystem(Schedule.Startup, setupCamera)
  .addSystem(Schedule.Startup, setupLighting)
  .addSystem(Schedule.Startup, setupFloor)
  .addSystem(Schedule.Startup, setupCube)
  .addSystem(Schedule.Startup, setupBeacon)
  .addSystem(Schedule.Startup, setupUi)
  .addSystem(Schedule.Update, handleQuit)
  .addSystem(Schedule.Update, rotateCubes)
  .addSystem(Schedule.Update, updateBeacons)
  .addSystem(Schedule.Update, drawBeaconGizmo)
  .addSystem(Schedule.Update, updateButtonVisuals)
  .addSystem(Schedule.Update, handleButtonClicks);

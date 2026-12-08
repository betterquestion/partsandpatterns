import { createGame } from "sdl-ts/app";
import * as Schedule from "sdl-ts/app/schedule";
import { AssetFeature } from "sdl-ts/assets";
import { AudioFeature } from "sdl-ts/audio";
import { DiagnosticsFeature } from "sdl-ts/diagnostics";
import { InputFeature } from "sdl-ts/input";
import { RenderFeature } from "sdl-ts/render";
import { TransformFeature } from "sdl-ts/transform";
import { UiFeature } from "sdl-ts/ui";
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

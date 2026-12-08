import { createGame } from "sdl-ts/app";
import * as Schedule from "sdl-ts/app/schedule";
import { AssetPlugin } from "sdl-ts/assets";
import { AudioPlugin } from "sdl-ts/audio";
import { DiagnosticsPlugin } from "sdl-ts/diagnostics";
import { InputPlugin } from "sdl-ts/input";
import { RenderPlugin } from "sdl-ts/render";
import { TransformPlugin } from "sdl-ts/transform";
import { UiPlugin } from "sdl-ts/ui";
import { setupAudioClips } from "./audio.ts";
import { setupCamera } from "./camera.ts";
import { handleQuit } from "./controls.ts";
import { drawBeaconGizmo } from "./gizmos.ts";
import { setupLighting } from "./lighting.ts";
import { rotateCubes, setupBeacon, setupCube, setupFloor, updateBeacons } from "./scene.ts";
import { DemoState } from "./state.ts";
import { handleButtonClicks, setupUi, updateButtonVisuals } from "./ui.ts";

export default createGame()
  .use(TransformPlugin)
  .use(AssetPlugin)
  .use(InputPlugin)
  .use(RenderPlugin)
  .use(AudioPlugin)
  .use(UiPlugin)
  .use(DiagnosticsPlugin)
  .insertResource(DemoState, DemoState.defaultFactory!())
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

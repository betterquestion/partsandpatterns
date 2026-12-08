import { createGame, Startup, Update } from "sdl-ts/app";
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
  .addSystem(Startup, setupAudioClips)
  .addSystem(Startup, setupCamera)
  .addSystem(Startup, setupLighting)
  .addSystem(Startup, setupFloor)
  .addSystem(Startup, setupCube)
  .addSystem(Startup, setupBeacon)
  .addSystem(Startup, setupUi)
  .addSystem(Update, handleQuit)
  .addSystem(Update, rotateCubes)
  .addSystem(Update, updateBeacons)
  .addSystem(Update, drawBeaconGizmo)
  .addSystem(Update, updateButtonVisuals)
  .addSystem(Update, handleButtonClicks);

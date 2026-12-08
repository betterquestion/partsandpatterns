import { createGame } from "sdl-ts/app";
import * as Schedule from "sdl-ts/app/schedule";
import { AssetPlugin } from "sdl-ts/assets";
import { DiagnosticsPlugin } from "sdl-ts/diagnostics";
import { InputPlugin } from "sdl-ts/input";
import { RenderPlugin } from "sdl-ts/render";
import { TransformPlugin } from "sdl-ts/transform";
import { setupBackground } from "./background.ts";
import { setupCamera } from "./camera.ts";
import { handleQuit } from "./controls.ts";
import { animateDrones, setupDrones } from "./drones.ts";
import { animateGems, setupGems } from "./gems.ts";
import { drawGizmos } from "./gizmos.ts";
import { fixedMove, PlayerActions, playerControl, setupPlayer } from "./player.ts";

// ---------------------------------------------------------------------------
// Game Definition
// ---------------------------------------------------------------------------

export default createGame()
  .use(TransformPlugin)
  .use(AssetPlugin)
  .use(InputPlugin)
  .use(PlayerActions)
  .use(RenderPlugin)
  .use(DiagnosticsPlugin)
  .addSystem(Schedule.Startup, setupCamera)
  .addSystem(Schedule.Startup, setupBackground)
  .addSystem(Schedule.Startup, setupGems)
  .addSystem(Schedule.Startup, setupDrones)
  .addSystem(Schedule.Startup, setupPlayer)
  .addSystem(Schedule.Update, handleQuit)
  .addSystem(Schedule.Update, playerControl)
  .addSystem(Schedule.FixedUpdate, fixedMove)
  .addSystem(Schedule.Update, animateDrones)
  .addSystem(Schedule.Update, animateGems)
  .addSystem(Schedule.Update, drawGizmos);

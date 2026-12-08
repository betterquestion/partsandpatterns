import { createGame } from "sdl-ts/app";
import * as Schedule from "sdl-ts/app/schedule";
import { AssetFeature } from "sdl-ts/assets";
import { DiagnosticsFeature } from "sdl-ts/diagnostics";
import { InputFeature } from "sdl-ts/input";
import { RenderFeature } from "sdl-ts/render";
import { TransformFeature } from "sdl-ts/transform";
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
  .use(TransformFeature)
  .use(AssetFeature)
  .use(InputFeature)
  .use(PlayerActions)
  .use(RenderFeature)
  .use(DiagnosticsFeature)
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

import { createGame, FixedUpdate, Startup, Update } from "sdl-ts/app";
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
  .use(PlayerActions.plugin)
  .use(RenderPlugin)
  .use(DiagnosticsPlugin)
  .addSystem(Startup, setupCamera)
  .addSystem(Startup, setupBackground)
  .addSystem(Startup, setupGems)
  .addSystem(Startup, setupDrones)
  .addSystem(Startup, setupPlayer)
  .addSystem(Update, handleQuit)
  .addSystem(Update, playerControl)
  .addSystem(FixedUpdate, fixedMove)
  .addSystem(Update, animateDrones)
  .addSystem(Update, animateGems)
  .addSystem(Update, drawGizmos);

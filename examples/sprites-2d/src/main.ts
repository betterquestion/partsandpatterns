import { createGame } from "partsandpatterns/app";
import * as Schedule from "partsandpatterns/app/schedule";
import { AssetFeature } from "partsandpatterns/assets";
import { DiagnosticsFeature } from "partsandpatterns/diagnostics";
import { InputFeature } from "partsandpatterns/input";
import { RenderFeature } from "partsandpatterns/render";
import { TransformFeature } from "partsandpatterns/transform";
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

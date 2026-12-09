import { system } from "partsandpatterns/app";
import { Commands } from "partsandpatterns/ecs";
import { camera3D } from "partsandpatterns/render";
import { Transform } from "partsandpatterns/transform";
import { GalleryCamera, MOOD_PRESETS } from "./mood.ts";

export const setupCamera = system(
  { commands: Commands },
  ({ commands }) => {
    // Camera framing the 5x3 PBR sphere grid
    commands.spawn(
      GalleryCamera(),
      camera3D({
        transform: Transform.fromXYZ(0, 5.2, 8.8).lookingAt(0, 0.35, -0.3),
        clearColor: MOOD_PRESETS.day.clear
      })
    );
  }
).named("MaterialsGallery::setupCamera");

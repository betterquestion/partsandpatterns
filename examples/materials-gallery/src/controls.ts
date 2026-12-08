import { system } from "sdl-ts/app";
import { Keyboard, ScanCode } from "sdl-ts/input";
import { PlatformResource } from "sdl-ts/platform";

export const handleQuit = system(
  { kb: Keyboard, platform: PlatformResource },
  ({ kb, platform }) => {
    if(kb.justPressed(ScanCode.Escape)) {
      platform.application.requestQuit();
    }
  }
).named("MaterialsGallery::quit");

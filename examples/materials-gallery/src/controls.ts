import { system } from "partsandpatterns/app";
import { Keyboard, ScanCode } from "partsandpatterns/input";
import { PlatformResource } from "partsandpatterns/platform";

export const handleQuit = system(
  { kb: Keyboard, platform: PlatformResource },
  ({ kb, platform }) => {
    if(kb.justPressed(ScanCode.Escape)) {
      platform.application.requestQuit();
    }
  }
).named("MaterialsGallery::quit");

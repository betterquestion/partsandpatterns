import { system } from "partsandpatterns/app";
import { mut } from "partsandpatterns/ecs";
import { Keyboard, ScanCode } from "partsandpatterns/input";
import { PlatformResource } from "partsandpatterns/platform";
import { Time } from "partsandpatterns/time";

export const handleQuit = system(
  { kb: Keyboard, platform: PlatformResource },
  ({ kb, platform }) => {
    if(kb.justPressed(ScanCode.Escape)) {
      platform.application.requestQuit();
    }
  }
).named("solar::quit");

export const handleTimeControls = system(
  { time: mut(Time), kb: Keyboard },
  ({ time, kb }) => {
    // Time-scale controls via VirtualClock
    if(kb.justPressed(ScanCode.Digit1)) time.scale = 0.25;
    if(kb.justPressed(ScanCode.Digit2)) time.scale = 1.0;
    if(kb.justPressed(ScanCode.Digit3)) time.scale = 3.0;
    if(kb.justPressed(ScanCode.KeyP)) {
      if(time.paused) time.unpause();
      else time.pause();
    }
  }
).named("solar::timeControls");

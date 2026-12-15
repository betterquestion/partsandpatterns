import { read, system } from "partsandpatterns/app";
import { AudioBus, AudioBuses, AudioPlayer } from "partsandpatterns/audio";
const SfxBus = new AudioBus("sfx");
const UiBus = new AudioBus("ui");
import { Commands, Component, managed, mut, query } from "partsandpatterns/ecs";
import { Color } from "partsandpatterns/math";
import { ChildOf } from "partsandpatterns/transform";
import {
  BackgroundColor,
  Border,
  Click,
  Interaction,
  uiEdges,
  UiNode,
  UiText
} from "partsandpatterns/ui";
import { DemoState } from "./state.ts";

const StatusText = Component.Tag("StatusText");
const MuteButtonLabel = Component.Tag("MuteButtonLabel");

const ButtonAction = Component.Struct("ButtonAction", {
  kind: managed<"chime" | "ping" | "mute">(() => "chime")
});

export const setupUi = system(
  { commands: Commands },
  ({ commands }) => {
    // -----------------------------------------------------------------------
    // ECS UI Tree (Flexbox HUD Panel + Interactive Buttons + Hint Bar)
    // -----------------------------------------------------------------------

    const panel = commands.spawn(
      UiNode({
        direction: "column",
        width: 448,
        left: 24,
        top: 24,
        padding: uiEdges(18),
        gap: 12
      }),
      BackgroundColor({ color: Color.srgb(0.07, 0.1, 0.16, 0.88) }),
      Border({ color: Color.srgb(0.22, 0.74, 0.97, 0.85), width: 2 })
    );

    commands.spawn(
      ChildOf(panel),
      UiNode({ height: 24 }),
      UiText({ text: "PARTS AND PATTERNS AUDIO + UI HUD", fontSize: 16, color: Color.hex(0x38bdf8) })
    );

    commands.spawn(
      ChildOf(panel),
      StatusText(),
      UiNode({ height: 22 }),
      UiText({ text: "CLICKS: 0   AUDIO: ON", fontSize: 14, color: Color.srgb(0.86, 0.9, 0.96) })
    );

    const btnRow = commands.spawn(
      ChildOf(panel),
      UiNode({
        direction: "row",
        height: 42,
        gap: 10
      })
    );

    const buttons: Array<{ label: string, kind: "chime" | "ping" | "mute", isMute?: boolean }> = [
      { label: "CHIME", kind: "chime" },
      { label: "PING", kind: "ping" },
      { label: "MUTE", kind: "mute", isMute: true }
    ];

    for(const b of buttons) {
      const btn = commands.spawn(
        ChildOf(btnRow),
        ButtonAction({ kind: b.kind }),
        UiNode({
          flexGrow: 1,
          justify: "center",
          align: "center",
          padding: uiEdges(8)
        }),
        BackgroundColor({ color: Color.srgb(0.14, 0.22, 0.34, 0.95) }),
        Border({ color: Color.srgb(0.35, 0.55, 0.78, 0.9), width: 1 }),
        Interaction()
      );
      if(b.isMute) {
        commands.spawn(
          ChildOf(btn),
          MuteButtonLabel(),
          UiNode(),
          UiText({ text: b.label, fontSize: 14, align: "center", color: Color.white() })
        );
      } else {
        commands.spawn(
          ChildOf(btn),
          UiNode(),
          UiText({ text: b.label, fontSize: 14, align: "center", color: Color.white() })
        );
      }
    }

    // Bottom-right hint bar
    commands.spawn(
      UiNode({
        width: 440,
        height: 34,
        right: 24,
        bottom: 24,
        padding: uiEdges(8, 14),
        justify: "center"
      }),
      BackgroundColor({ color: Color.srgb(0.06, 0.08, 0.14, 0.8) }),
      Border({ color: Color.srgb(0.28, 0.36, 0.48, 0.7), width: 1 }),
      UiText({ text: "CLICK OR TAB+ENTER  |  ESC QUIT", fontSize: 12, align: "center", color: Color.srgb(0.75, 0.82, 0.92) })
    );
  }
).named("UiAudio::setupUi");

export const updateButtonVisuals = system(
  {
    buttons: query({
      inter: Interaction,
      bg: mut(BackgroundColor)
    }).where(ButtonAction)
  },
  ({ buttons }) => {
    // Visual hover / press feedback on buttons
    for(const [, { inter, bg }] of buttons) {
      if(inter.state === "pressed") {
        bg.color.set(0.22, 0.55, 0.88, 0.98);
      } else if(inter.state === "hovered") {
        bg.color.set(0.18, 0.34, 0.52, 0.96);
      } else {
        bg.color.set(0.14, 0.22, 0.34, 0.95);
      }
    }
  }
).named("UiAudio::updateButtonVisuals");

export const handleButtonClicks = system(
  {
    clicks: read(Click),
    buses: mut(AudioBuses),
    state: mut(DemoState),
    commands: Commands,
    buttons: query({ action: ButtonAction }),
    statusNodes: query({ text: mut(UiText) }).where(StatusText),
    muteLabels: query({ text: mut(UiText) }).where(MuteButtonLabel)
  },
  ({ clicks, buses, state, commands, buttons, statusNodes, muteLabels }) => {
    const actionsByEntity = new Map<number, "chime" | "ping" | "mute">();
    for(const [entity, { action }] of buttons) {
      actionsByEntity.set(entity, action.kind);
    }

    let changed = false;
    for(const ev of clicks.read()) {
      const kind = actionsByEntity.get(ev.entity);
      if(!kind) continue;
      state.clicks++;
      changed = true;

      if(kind === "chime" && state.chimeClip !== null) {
        commands.spawn(AudioPlayer({ clip: state.chimeClip, mode: "despawn", volume: 0.9, bus: UiBus }));
      } else if(kind === "ping" && state.pingClip !== null) {
        commands.spawn(AudioPlayer({ clip: state.pingClip, mode: "despawn", volume: 0.85, bus: SfxBus }));
      } else if(kind === "mute") {
        buses.setMuted(AudioBus.Master, !buses.isMuted(AudioBus.Master));
      }
    }

    if(changed) {
      const muted = buses.isMuted(AudioBus.Master);
      for(const [, { text }] of statusNodes) {
        text.text = `CLICKS: ${state.clicks}   AUDIO: ${muted ? "MUTED" : "ON"}`;
      }
      for(const [, { text }] of muteLabels) {
        text.text = muted ? "UNMUTE" : "MUTE";
      }
    }
  }
).named("UiAudio::handleButtonClicks");

import { createGame, read, Startup, system, Update } from "sdl-ts/app";
import { AssetPlugin, Assets } from "sdl-ts/assets";
import {
  AudioBuses,
  AudioClip,
  AudioListener,
  AudioPlayer,
  AudioPlugin,
  createChordClip,
  createToneClip,
  SpatialAudio,
  type AudioClipData
} from "sdl-ts/audio";
import { DiagnosticsPlugin, Gizmos } from "sdl-ts/diagnostics";
import { Commands, Component, defineResource, managed, mut, query, type Handle } from "sdl-ts/ecs";
import { InputPlugin, Keyboard, ScanCode } from "sdl-ts/input";
import { Color, Quat } from "sdl-ts/math";
import { PlatformResource } from "sdl-ts/platform";
import {
  camera3D,
  CastShadows,
  createCubeMesh,
  createPlaneMesh,
  createSphereMesh,
  DirectionalLight,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  ReceiveShadows,
  RenderPlugin,
  StandardMaterial
} from "sdl-ts/render";
import { Time } from "sdl-ts/time";
import { ChildOf, Transform, TransformPlugin } from "sdl-ts/transform";
import {
  BackgroundColor,
  Border,
  Click,
  Interaction,
  uiEdges,
  UiNode,
  UiPlugin,
  UiText
} from "sdl-ts/ui";

const SpinCube = Component.Tag("SpinCube");
const SoundBeacon = Component.Tag("SoundBeacon");
const StatusText = Component.Tag("StatusText");
const MuteButtonLabel = Component.Tag("MuteButtonLabel");

const ButtonAction = Component.Struct("ButtonAction", {
  kind: managed<"chime" | "ping" | "mute">(() => "chime")
});

interface AudioDemoState {
  clicks: number,
  chimeClip: Handle<AudioClipData> | null,
  pingClip: Handle<AudioClipData> | null
}

const DemoState = defineResource<AudioDemoState>("AudioDemoState", () => ({
  clicks: 0,
  chimeClip: null,
  pingClip: null
}));

const setup = system(
  {
    meshes: Assets(Mesh),
    materials: Assets(Material),
    clips: Assets(AudioClip),
    state: mut(DemoState),
    commands: Commands
  },
  ({ meshes, materials, clips, state, commands }) => {
    // Procedural audio clips (chime chord, crisp ping, soft spatial hum)
    state.chimeClip = clips.add(createChordClip([523.25, 659.25, 783.99], 0.35, { waveform: "sine", gain: 0.35 }));
    state.pingClip = clips.add(createToneClip(880, 0.14, { waveform: "triangle", gain: 0.3 }));
    const beaconClip = clips.add(createToneClip(220, 0.5, { waveform: "sine", gain: 0.12 }));

    // 3D Camera with AudioListener
    commands.spawn(
      AudioListener(),
      ...camera3D({
        transform: Transform.fromXYZ(0, 3.6, 7.2).lookingAt(0, 0.3, 0),
        clearColor: Color.srgb(0.06, 0.08, 0.13)
      })
    );

    // Shadow-casting directional light
    commands.spawn(
      DirectionalLight({
        color: Color.linear(1.0, 0.96, 0.9),
        illuminance: 14500,
        shadows: true
      }),
      Transform.fromXYZ(5, 8, 5).lookingAt(0, 0, 0)
    );

    // Floor + spinning hero cube + orbiting spatial audio beacon
    const floorMesh = meshes.add(createPlaneMesh(16, 16));
    const cubeMesh = meshes.add(createCubeMesh(1.5));
    const sphereMesh = meshes.add(createSphereMesh(0.32, 24, 16));

    const floorMat = materials.add(StandardMaterial({ baseColor: Color.srgb(0.18, 0.22, 0.28), roughness: 0.8 }));
    const cubeMat = materials.add(StandardMaterial({ baseColor: Color.srgb(0.22, 0.72, 0.96), metallic: 0.35, roughness: 0.28 }));
    const beaconMat = materials.add(StandardMaterial({
      baseColor: Color.srgb(0.98, 0.8, 0.2),
      emissive: Color.linear(0.75, 0.55, 0.1),
      roughness: 0.2
    }));

    commands.spawn(
      Mesh3D({ mesh: floorMesh }),
      MeshMaterial({ material: floorMat }),
      ReceiveShadows(),
      Transform.fromXYZ(0, -1.1, 0)
    );

    commands.spawn(
      SpinCube(),
      Mesh3D({ mesh: cubeMesh }),
      MeshMaterial({ material: cubeMat }),
      CastShadows(),
      ReceiveShadows(),
      Transform.fromXYZ(0, 0.25, 0)
    );

    commands.spawn(
      SoundBeacon(),
      Mesh3D({ mesh: sphereMesh }),
      MeshMaterial({ material: beaconMat }),
      CastShadows(),
      SpatialAudio({ minDistance: 1.5, maxDistance: 16, rolloff: 1.0 }),
      AudioPlayer({ clip: beaconClip, mode: "loop", volume: 0.35, bus: "music" }),
      Transform.fromXYZ(3.0, 0.4, 0)
    );

    // -----------------------------------------------------------------------
    // ECS UI Tree (Flexbox HUD Panel + Interactive Buttons + Hint Bar)
    // -----------------------------------------------------------------------

    const panel = commands.spawn(
      UiNode({
        direction: "column",
        width: 390,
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
      UiText({ text: "SDL-TS AUDIO + UI HUD", fontSize: 16, color: Color.hex(0x38bdf8) })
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
).named("UiAudio::setup");

const updateScene = system(
  {
    time: Time,
    kb: Keyboard,
    platform: PlatformResource,
    gizmos: Gizmos,
    cubes: query({ t: mut(Transform) }).where(SpinCube),
    beacons: query({ t: mut(Transform) }).where(SoundBeacon)
  },
  ({ time, kb, platform, gizmos, cubes, beacons }) => {
    if(kb.justPressed(ScanCode.Escape)) {
      platform.application.requestQuit();
      return;
    }

    const elapsed = time.elapsed;
    for(const [, { t }] of cubes) {
      const q = Quat.fromAxisAngle([0.35, 1, 0.2], elapsed * 0.85);
      t.rotation.set(q.x, q.y, q.z, q.w);
    }

    const bx = Math.cos(elapsed * 1.1) * 3.1;
    const bz = Math.sin(elapsed * 1.1) * 2.4;
    for(const [, { t }] of beacons) {
      t.position.set(bx, 0.4 + Math.sin(elapsed * 2.4) * 0.25, bz);
    }
    gizmos.circle([0, 0.4, 0], 3.1, Color.srgb(0.28, 0.38, 0.52, 0.6), 48);
  }
).named("UiAudio::scene");

const handleUi = system(
  {
    clicks: read(Click),
    buses: AudioBuses,
    state: mut(DemoState),
    commands: Commands,
    buttons: query({
      action: ButtonAction,
      inter: Interaction,
      bg: mut(BackgroundColor)
    }),
    statusNodes: query({ text: mut(UiText) }).where(StatusText),
    muteLabels: query({ text: mut(UiText) }).where(MuteButtonLabel)
  },
  ({ clicks, buses, state, commands, buttons, statusNodes, muteLabels }) => {
    // Visual hover / press feedback on buttons
    const actionsByEntity = new Map<number, "chime" | "ping" | "mute">();
    for(const [entity, { action, inter, bg }] of buttons) {
      actionsByEntity.set(entity, action.kind);
      if(inter.state === "pressed") {
        bg.color.set(0.22, 0.55, 0.88, 0.98);
      } else if(inter.state === "hovered") {
        bg.color.set(0.18, 0.34, 0.52, 0.96);
      } else {
        bg.color.set(0.14, 0.22, 0.34, 0.95);
      }
    }

    let changed = false;
    for(const ev of clicks.read()) {
      const kind = actionsByEntity.get(ev.entity);
      if(!kind) continue;
      state.clicks++;
      changed = true;

      if(kind === "chime" && state.chimeClip !== null) {
        commands.spawn(AudioPlayer({ clip: state.chimeClip, mode: "despawn", volume: 0.9, bus: "ui" }));
      } else if(kind === "ping" && state.pingClip !== null) {
        commands.spawn(AudioPlayer({ clip: state.pingClip, mode: "despawn", volume: 0.85, bus: "sfx" }));
      } else if(kind === "mute") {
        buses.setMuted("master", !buses.isMuted("master"));
      }
    }

    if(changed) {
      const muted = buses.isMuted("master");
      for(const [, { text }] of statusNodes) {
        text.text = `CLICKS: ${state.clicks}   AUDIO: ${muted ? "MUTED" : "ON"}`;
      }
      for(const [, { text }] of muteLabels) {
        text.text = muted ? "UNMUTE" : "MUTE";
      }
    }
  }
).named("UiAudio::handleUi");

export default createGame()
  .use(TransformPlugin)
  .use(AssetPlugin)
  .use(InputPlugin)
  .use(RenderPlugin)
  .use(AudioPlugin)
  .use(UiPlugin)
  .use(DiagnosticsPlugin)
  .insertResource(DemoState, DemoState.defaultFactory!())
  .addSystem(Startup, setup)
  .addSystem(Update, updateScene)
  .addSystem(Update, handleUi);

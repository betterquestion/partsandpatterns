import { Feature, Startup, system, Update, type Game } from "../app/index.ts";
import { Commands, Component, defineResource, mut, query } from "../ecs/index.ts";
import { Keyboard, ScanCode } from "../input/index.ts";
import { Color } from "../math/index.ts";
import { RealTime } from "../time/index.ts";
import { ChildOf } from "../transform/index.ts";
import { BackgroundColor, UiFeature, UiNode, UiText, uiEdges } from "../ui/index.ts";
import { Profiler } from "./profiler.ts";

const Panel = Component.Tag("ProfilerPanel");
const Readout = Component.Tag("ProfilerReadout");
const Capture = defineResource<Profiler>("ProfilerCapture");

function metric(label: string, value: number) {
  return label.slice(0, 21).padEnd(21) + value.toFixed(2).padStart(7) + " MS";
}

function formatReadout(profiler: Readonly<Profiler>, fps: number) {
  const latest = profiler.latest!;
  const systems = new Map<string, number>();
  let cpu = 0;
  let samples = 0;
  let gpu = 0;
  let gpuSamples = 0;
  for(const frame of profiler.recentFrames(30)) {
    samples++;
    cpu += frame.durationMs;
    for(const span of frame.spans) {
      if(span.kind !== "system") continue;
      systems.set(span.name, (systems.get(span.name) ?? 0) + span.durationMs);
    }
    if(frame.gpuPasses) {
      gpuSamples++;
      for(const pass of frame.gpuPasses) gpu += pass.durationMs;
    }
  }
  const top = [...systems].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const lines = [
    metric("CPU FRAME", cpu / samples),
    gpuSamples ? metric("GPU PASSES", gpu / gpuSamples) : "GPU PASSES                  N/A",
    Math.round(fps) + " FPS    " + latest.entities + " ENT    " + latest.archetypes + " ARCH",
    "",
    "TOP SYSTEMS / FRAME"
  ];
  for(const [name, total] of top) lines.push(metric(name.replace("Feature::", " / "), total / samples));
  return lines.join("\n").toUpperCase();
}

/** Adds a toggleable overlay to games with input and rendering enabled. */
export class ProfilerHud extends Feature {
  build(game: Game) {
    game.use(Profiler).use(UiFeature);
    const profiler = game.frameObserver;
    if(!(profiler instanceof Profiler)) throw new Error("ProfilerHud requires a Profiler");
    game.insertResource(Capture, profiler);
    game.addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
      const panel = commands.spawn(
        Panel,
        UiNode({ right: 12, top: 12, width: 328, padding: uiEdges(12), gap: 8, zIndex: 99999 }),
        BackgroundColor({ color: Color.linear(0.035, 0.06, 0.11, 0.94) })
      );
      commands.spawn(
        ChildOf(panel),
        UiNode({ height: 20 }),
        UiText({ text: "PROFILER              F3 HIDE", fontSize: 13, color: Color.hex(0x55e1c1) })
      );
      commands.spawn(
        Readout,
        ChildOf(panel),
        UiNode({ height: 132 }),
        UiText({ text: "SAMPLING", fontSize: 12, color: Color.hex(0xe3edff) })
      );
    }).named("ProfilerHud::spawn"));

    let elapsed = 0;
    let frames = 0;
    game.addSystem(Update, system({
      keys: Keyboard,
      time: RealTime,
      capture: Capture,
      panels: query({ node: mut(UiNode) }).where(Panel),
      readouts: query({ label: mut(UiText) }).where(Readout)
    }, ({ keys, time, capture, panels, readouts }) => {
      elapsed += time.delta;
      frames++;
      const toggle = keys.justPressed(ScanCode.F3);
      for(const [, { node }] of panels) {
        if(toggle) node.display = node.display === "none" ? "flex" : "none";
        if(node.display === "none") return;
      }
      if(!capture.latest || (!toggle && elapsed < 0.25 && capture.latest.number !== 1)) return;
      const text = formatReadout(capture, elapsed > 0 ? frames / elapsed : 0);
      for(const [, { label }] of readouts) label.text = text;
      elapsed = 0;
      frames = 0;
    }).named("ProfilerHud::update"));
  }
}

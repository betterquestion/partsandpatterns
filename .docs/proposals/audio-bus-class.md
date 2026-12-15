# `AudioBus` Class

## Problem

Audio mixer buses are currently addressed by raw `string` names (`"master"`, `"sfx"`, `"music"`, `"ui"`), and `AudioBusesState.ensure(name)` silently creates any unknown string on first access:

```ts
AudioPlayer({ clip: chimeClip, bus: "ui" });
buses.setMuted("master", true);
```

A typo like `buses.setMuted("maste", true)` or `bus: "msuic"` compiles without error and silently creates an unused bus instead of muting `"master"` or routing to `"music"`.

## Proposed Design

Introduce a lightweight `AudioBus` value class with `AudioBus.Master` as the single built-in root bus and a public constructor for arbitrary user-defined buses (with an optional parent bus for hierarchical submix routing, defaulting to `AudioBus.Master`):

```ts
export class AudioBus {
  static readonly Master = new AudioBus("master");

  constructor(
    readonly name: string,
    readonly parent: AudioBus | null = AudioBus.Master
  ) {}
}
```

### Example Usage

```ts
// Define your game's buses (one line each, typo-proof via shared constants):
export const SfxBus = new AudioBus("sfx");
export const WeaponsBus = new AudioBus("weapons", SfxBus);
export const MusicBus = new AudioBus("music");
export const UiBus = new AudioBus("ui");

AudioPlayer({ clip: chimeClip, mode: "despawn", volume: 0.9, bus: UiBus });
buses.setMuted(AudioBus.Master, !buses.isMuted(AudioBus.Master));
buses.setVolume(SfxBus, 0.8);
```

## Key Properties

- Everything lives on one symbol (`AudioBus` is both the runtime value and the TypeScript type).
- Only `AudioBus.Master` is built-in; games define their own bus hierarchy arbitrarily in one line per bus.
- Parent routing (`new AudioBus("weapons", SfxBus)`) forms a submix tree under `AudioBus.Master`.

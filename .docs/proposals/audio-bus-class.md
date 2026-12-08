# `AudioBus` Class

## Problem

Audio mixer buses are currently addressed by raw `string` names (`"master"`, `"sfx"`, `"music"`, `"ui"`), and `AudioBusesState.ensure(name)` silently creates any unknown string on first access:

```ts
AudioPlayer({ clip: chimeClip, bus: "ui" });
buses.setMuted("master", true);
```

A typo like `buses.setMuted("maste", true)` or `bus: "msuic"` compiles without error and silently creates an unused bus instead of muting `"master"` or routing to `"music"`.

## Proposed Design

Introduce a lightweight `AudioBus` value class with static built-in buses and a public constructor for custom buses:

```ts
export class AudioBus {
  static readonly Master = new AudioBus("master");
  static readonly Sfx = new AudioBus("sfx");
  static readonly Music = new AudioBus("music");
  static readonly Ui = new AudioBus("ui");

  constructor(readonly name: string) {}
}
```

### Example Usage

```ts
// Built-in buses (autocomplete + typo-proof):
AudioPlayer({ clip: chimeClip, mode: "despawn", volume: 0.9, bus: AudioBus.Ui });
buses.setMuted(AudioBus.Master, !buses.isMuted(AudioBus.Master));

// Custom user buses:
export const VoiceBus = new AudioBus("voice");
AudioPlayer({ clip: dialogueClip, bus: VoiceBus });
buses.setVolume(VoiceBus, 0.8);
```

## Key Properties

- Everything lives on one symbol (`AudioBus` is both the runtime value and the TypeScript type).
- Built-in buses are discoverable via `AudioBus.*`.
- Custom buses remain completely open and extensible with zero boilerplate.

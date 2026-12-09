import { expect, it, spyOn } from "bun:test";
import game from "../../../examples/match-3/src/main.ts";
import { query } from "../src/ecs/index.ts";
import { MouseButton } from "../src/input/index.ts";
import { PlatformResource } from "../src/platform/index.ts";
import { Sprite } from "../src/render/index.ts";
import { Transform } from "../src/transform/index.ts";
import { UiText } from "../src/ui/index.ts";

it("refills every tile position after a scoring swap", () => {
  // This seed gives the drag below two runs of three without a cascade.
  let seed = 8;
  const random = spyOn(Math, "random").mockImplementation(() => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  });

  function advanceFrames(count: number) {
    for(let i = 0; i < count; i++) game.frame(1 / 60);
  }

  function tilePositions() {
    const positions: string[] = [];
    for(const [, { tf, sprite }] of game.world.query(query({ tf: Transform, sprite: Sprite }))) {
      if(sprite.width === 68) positions.push(`${tf.position.x},${tf.position.y}`);
    }
    return positions.sort();
  }

  try {
    game.start();
    const { input } = game.world.requireResource(PlatformResource);
    advanceFrames(60);
    const initialPositions = tilePositions();
    expect(new Set(initialPositions).size).toBe(64);

    input.push({ kind: "mouseMove", x: 864, y: 246, deltaX: 864, deltaY: 246 });
    input.push({ kind: "mouseButtonDown", button: MouseButton.Left });
    advanceFrames(1);
    input.push({ kind: "mouseMove", x: 864, y: 322, deltaX: 0, deltaY: 76 });
    advanceFrames(1);
    input.push({ kind: "mouseButtonUp", button: MouseButton.Left });
    advanceFrames(120);

    const hud = Array.from(game.world.query(query({ text: UiText })), ([, { text }]) => text.text);
    expect(hud).toContain("MOVES: 1");
    expect(hud).toContain("SCORE: 300   BEST: 300");
    expect(tilePositions()).toEqual(initialPositions);
  } finally {
    random.mockRestore();
  }
});

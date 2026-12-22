# `@partsandpatterns/physics-3d`

3D physics for Parts & Patterns, powered by [Box3D](https://github.com/erincatto/box3d).

## Installation

Install the `.tgz` asset of a `physics-3d@…` [release](https://github.com/betterquestion/partsandpatterns/releases) next to `partsandpatterns`. It includes the native plugin for Linux x64. Then load the plugin in `partsandpatterns.config.ts`:

```ts
import { defineConfig } from "partsandpatterns/config";

export default defineConfig({
  entry: "src/main.ts",
  plugins: ["@partsandpatterns/physics-3d"]
});
```

Without the plugin, the feature falls back to a simplified simulation meant for tests.

## Quick start

```ts
import { createGame, Startup, system } from "partsandpatterns/app";
import { Commands } from "partsandpatterns/ecs";
import { Transform, TransformFeature } from "partsandpatterns/transform";
import { Collider3D, Physics3DFeature, RigidBody3D } from "@partsandpatterns/physics-3d";

export default createGame()
  .use(TransformFeature)
  .use(new Physics3DFeature({ gravity: [0, -9.81, 0] }))
  .addSystem(Startup, system({ commands: Commands }, ({ commands }) => {
    commands.spawn(RigidBody3D({ type: "static" }), Collider3D({ p0: 10, p1: 0.5, p2: 10 }));
    commands.spawn(Transform.fromXYZ(0, 3, 0), RigidBody3D(), Collider3D({ shape: "sphere", p0: 0.5 }));
  }));
```

See the [physics documentation](https://github.com/betterquestion/partsandpatterns/blob/main/.docs/rendering-and-subsystems.md) for components, events and queries. Box3D is used under the MIT license in `third-party/Box3D.txt`.

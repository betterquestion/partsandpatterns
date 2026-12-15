import type { AssetServer } from "partsandpatterns/assets";
import { AudioBus, AudioPlayer, SpatialAudio, type AudioClipData } from "partsandpatterns/audio";
const SfxBus = new AudioBus("sfx");
import type { Commands, Handle } from "partsandpatterns/ecs";
import { Quat } from "partsandpatterns/math";
import {
  CastShadows,
  Mesh,
  Mesh3D,
  MeshMaterial,
  ReceiveShadows,
  type StandardMaterialData
} from "partsandpatterns/render";
import { ChildOf, Transform } from "partsandpatterns/transform";
import { PlayerEngineAudio, Racer, WheelPart } from "./state.ts";

export interface TruckMeshSpec {
  readonly file: string,
  readonly bodyMesh: number,
  readonly undersideMesh: number,
  readonly wheels: ReadonlyArray<{ readonly mesh: number, readonly pos: readonly [number, number, number], readonly front: boolean }>
}

export const TRUCK_SPECS: Record<"red" | "green" | "yellow" | "purple", TruckMeshSpec> = {
  red: {
    file: "models/vehicle-truck-red.glb",
    undersideMesh: 0,
    bodyMesh: 5,
    wheels: [
      { mesh: 1, pos: [0.55, 0.3, -0.657], front: false },
      { mesh: 2, pos: [-0.55, 0.3, -0.657], front: false },
      { mesh: 3, pos: [0.55, 0.3, 0.857], front: true },
      { mesh: 4, pos: [-0.55, 0.3, 0.857], front: true }
    ]
  },
  green: {
    file: "models/vehicle-truck-green.glb",
    undersideMesh: 0,
    bodyMesh: 2,
    wheels: [
      { mesh: 1, pos: [0.55, 0.3, -0.657], front: false },
      { mesh: 3, pos: [-0.55, 0.3, -0.657], front: false },
      { mesh: 4, pos: [0.55, 0.3, 0.857], front: true },
      { mesh: 5, pos: [-0.55, 0.3, 0.857], front: true }
    ]
  },
  yellow: {
    file: "models/vehicle-truck-yellow.glb",
    undersideMesh: 0,
    bodyMesh: 5,
    wheels: [
      { mesh: 1, pos: [0.55, 0.3, -0.657], front: false },
      { mesh: 2, pos: [-0.55, 0.3, -0.657], front: false },
      { mesh: 3, pos: [0.55, 0.3, 0.857], front: true },
      { mesh: 4, pos: [-0.55, 0.3, 0.857], front: true }
    ]
  },
  purple: {
    file: "models/vehicle-truck-purple.glb",
    undersideMesh: 0,
    bodyMesh: 5,
    wheels: [
      { mesh: 1, pos: [0.55, 0.3, -0.657], front: false },
      { mesh: 2, pos: [-0.55, 0.3, -0.657], front: false },
      { mesh: 3, pos: [0.55, 0.3, 0.857], front: true },
      { mesh: 4, pos: [-0.55, 0.3, 0.857], front: true }
    ]
  }
};

export function spawnTruck(
  commands: Commands,
  assetServer: AssetServer,
  mat: Handle<StandardMaterialData>,
  colorKey: keyof typeof TRUCK_SPECS,
  startPos: readonly [number, number, number],
  isPlayer: boolean,
  racerId: number,
  laneOffset: number,
  targetSpeed: number,
  engineClip: Handle<AudioClipData>
): void {
  const spec = TRUCK_SPECS[colorKey];
  const root = commands.spawn(
    Racer({
      id: racerId,
      isPlayer,
      speed: 0,
      yaw: Math.PI * 0.5,
      steerAngle: 0,
      wheelSpin: 0,
      waypointIndex: 0,
      laneOffset,
      targetSpeed,
      lap: 1,
      progress: 0,
      passedHalfway: false
    }),
    Transform({
      position: [startPos[0], startPos[1], startPos[2]],
      rotation: Quat.fromAxisAngle([0, 1, 0], Math.PI * 0.5)
    })
  );

  // Body
  commands.spawn(
    ChildOf(root),
    Transform.fromXYZ(0, 0.4, 0),
    Mesh3D({ mesh: assetServer.load(Mesh, `${spec.file}#Mesh${spec.bodyMesh}`) }),
    MeshMaterial({ material: mat }),
    CastShadows,
    ReceiveShadows
  );

  // Underside
  commands.spawn(
    ChildOf(root),
    Transform.fromXYZ(0, 0.3, 0.1),
    Mesh3D({ mesh: assetServer.load(Mesh, `${spec.file}#Mesh${spec.undersideMesh}`) }),
    MeshMaterial({ material: mat }),
    CastShadows
  );

  // 4 animated wheels
  for(const w of spec.wheels) {
    commands.spawn(
      ChildOf(root),
      WheelPart({ isFront: w.front, racerId }),
      Transform.fromXYZ(w.pos[0], w.pos[1], w.pos[2]),
      Mesh3D({ mesh: assetServer.load(Mesh, `${spec.file}#Mesh${w.mesh}`) }),
      MeshMaterial({ material: mat }),
      CastShadows
    );
  }

  // Spatial engine audio on AI trucks, non-spatial speed-pitched engine on player
  if(isPlayer) {
    commands.spawn(
      ChildOf(root),
      PlayerEngineAudio,
      Transform.fromXYZ(0, 0.5, 0),
      AudioPlayer({ clip: engineClip, bus: SfxBus, mode: "loop", volume: 0.22, pitch: 0.85 })
    );
  } else {
    commands.spawn(
      ChildOf(root),
      Transform.fromXYZ(0, 0.5, 0),
      AudioPlayer({ clip: engineClip, bus: SfxBus, mode: "loop", volume: 0.26, pitch: 0.95 + racerId * 0.08 }),
      SpatialAudio({ minDistance: 3, maxDistance: 28, rolloff: 1.2 })
    );
  }
}

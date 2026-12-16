import { describe, expect, it } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { createGame } from "../src/app/index.ts";
import { AssetFeature, AssetServer } from "../src/assets/index.ts";
import { Color, Quat, Vec3 } from "../src/math/index.ts";
import { resolveNativeHostArtifact } from "../src/platform/native-host.ts";
import {
  createCubeMesh,
  GltfNodeName,
  GltfScene,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  parseGltfMeshSubAsset,
  parseGltfSceneSubAsset,
  RenderFeature,
  resolveGltfRelativeUri,
  SceneRoot,
  spawnGltfScene,
  StandardMaterial,
  type GltfSceneData
} from "../src/render/index.ts";
import { ChildOf, GlobalTransform, Transform, TransformFeature } from "../src/transform/index.ts";

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for(let i = 0; i < bytes.length; i++) {
    c ^= bytes[i]!;
    for(let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for(let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function makeSolidPng(width: number, height: number, rgba: readonly [number, number, number, number]): Uint8Array {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = new Uint8Array(13);
  const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, width, false);
  idv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = new Uint8Array(height * (1 + width * 4));
  for(let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0; // filter none
    for(let x = 0; x < width; x++) {
      const p = rowStart + 1 + x * 4;
      raw[p] = rgba[0];
      raw[p + 1] = rgba[1];
      raw[p + 2] = rgba[2];
      raw[p + 3] = rgba[3];
    }
  }
  const idat = new Uint8Array(deflateSync(raw));
  const c1 = pngChunk("IHDR", ihdr);
  const c2 = pngChunk("IDAT", idat);
  const c3 = pngChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  out.set(sig, off); off += sig.length;
  out.set(c1, off); off += c1.length;
  out.set(c2, off); off += c2.length;
  out.set(c3, off);
  return out;
}

function buildGlb(jsonObj: Record<string, unknown>, binData?: Uint8Array): Uint8Array {
  const jsonRaw = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonPaddedLen = (jsonRaw.length + 3) & ~3;
  const jsonChunk = new Uint8Array(jsonPaddedLen);
  jsonChunk.fill(0x20);
  jsonChunk.set(jsonRaw);

  const binPaddedLen = binData ? ((binData.length + 3) & ~3) : 0;
  const totalLen = 12 + 8 + jsonPaddedLen + (binData ? 8 + binPaddedLen : 0);
  const glb = new Uint8Array(totalLen);
  const dv = new DataView(glb.buffer);
  dv.setUint32(0, 0x46546c67, true); // "glTF"
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonPaddedLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // "JSON"
  glb.set(jsonChunk, 20);

  if(binData) {
    const binOff = 20 + jsonPaddedLen;
    dv.setUint32(binOff, binPaddedLen, true);
    dv.setUint32(binOff + 4, 0x004e4942, true); // "BIN\0"
    glb.set(binData, binOff + 8);
  }
  return glb;
}

function concatAligned(chunks: Uint8Array[]): { buffer: Uint8Array, offsets: number[], lengths: number[] } {
  const offsets: number[] = [];
  const lengths: number[] = [];
  let total = 0;
  for(const c of chunks) {
    const aligned = (total + 3) & ~3;
    offsets.push(aligned);
    lengths.push(c.length);
    total = aligned + c.length;
  }
  const paddedTotal = (total + 3) & ~3;
  const buffer = new Uint8Array(paddedTotal);
  for(let i = 0; i < chunks.length; i++) {
    buffer.set(chunks[i]!, offsets[i]!);
  }
  return { buffer, offsets, lengths };
}

async function runNativeBundle(
  tmpDir: string,
  entryCode: string,
  options: { appMode?: boolean, frames?: number } = {}
): Promise<{ exitCode: number, stdout: string, stderr: string }> {
  const artifact = resolveNativeHostArtifact();
  const entryTs = join(tmpDir, "entry.ts");
  const bundleJs = join(tmpDir, "entry.bundle.js");
  writeFileSync(entryTs, entryCode, "utf8");

  const buildRes = await Bun.build({
    entrypoints: [entryTs],
    outdir: tmpDir,
    naming: "entry.bundle.js",
    target: "browser",
    format: "esm"
  });
  if(!buildRes.success) {
    throw new Error(`Bun.build failed: ${buildRes.logs.map(l => l.message).join("\n")}`);
  }

  const args = options.appMode
    ? [artifact.path, "--app", bundleJs, "--frames", String(options.frames ?? 8), "--assets", join(tmpDir, "assets")]
    : [artifact.path, bundleJs];

  const proc = Bun.spawnSync(args, {
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      SDL_VIDEODRIVER: "dummy",
      SDL_AUDIODRIVER: "dummy"
    }
  });

  return {
    exitCode: proc.exitCode,
    stdout: new TextDecoder().decode(proc.stdout).trim(),
    stderr: new TextDecoder().decode(proc.stderr).trim()
  };
}

describe("glTF pure helpers & ECS scene spawning", () => {
  it("parses mesh and scene sub-asset selectors", () => {
    expect(parseGltfMeshSubAsset(undefined)).toEqual({ meshIndex: 0, primitiveIndex: undefined });
    expect(parseGltfMeshSubAsset("Mesh0")).toEqual({ meshIndex: 0, primitiveIndex: undefined });
    expect(parseGltfMeshSubAsset("Mesh3")).toEqual({ meshIndex: 3, primitiveIndex: undefined });
    expect(parseGltfMeshSubAsset("Mesh2.1")).toEqual({ meshIndex: 2, primitiveIndex: 1 });
    expect(parseGltfMeshSubAsset("Mesh4/Primitive2")).toEqual({ meshIndex: 4, primitiveIndex: 2 });

    expect(parseGltfSceneSubAsset(undefined)).toBeUndefined();
    expect(parseGltfSceneSubAsset("Scene0")).toBe(0);
    expect(parseGltfSceneSubAsset("Scene2")).toBe(2);
    expect(() => parseGltfSceneSubAsset("BadSelector")).toThrow();
  });

  it("resolves relative glTF URIs safely and rejects traversal/absolute/scheme URIs", () => {
    expect(resolveGltfRelativeUri("models/truck/scene.gltf", "buffer.bin")).toBe("models/truck/buffer.bin");
    expect(resolveGltfRelativeUri("models/truck/scene.gltf", "../textures/albedo.png")).toBe("models/textures/albedo.png");
    expect(resolveGltfRelativeUri("scene.gltf", "sub/tex%20a.png")).toBe("sub/tex a.png");

    expect(() => resolveGltfRelativeUri("models/scene.gltf", "../../etc/passwd")).toThrow();
    expect(() => resolveGltfRelativeUri("models/scene.gltf", "/etc/passwd")).toThrow();
    expect(() => resolveGltfRelativeUri("models/scene.gltf", "file:///etc/passwd")).toThrow();
    expect(() => resolveGltfRelativeUri("models/scene.gltf", "http://example.com/a.bin")).toThrow();
    expect(() => resolveGltfRelativeUri("models/scene.gltf", "https:example.com/a.bin")).toThrow();
    expect(() => resolveGltfRelativeUri("models/scene.gltf", "data:application/octet-stream;base64,AA==")).toThrow();
    expect(() => resolveGltfRelativeUri("models/scene.gltf", "C:\\Windows\\a.bin")).toThrow();
    expect(() => resolveGltfRelativeUri("models/scene.gltf", "bad\0name.bin")).toThrow();
  });

  it("spawns GltfSceneData as ChildOf trees with authored transforms, multi-primitive children, and SceneRoot auto-spawning", () => {
    const game = createGame({ mode: "test" })
      .use(AssetFeature)
      .use(TransformFeature)
      .use(RenderFeature);

    game.start();

    const assets = game.world.requireResource(AssetServer);
    const meshA = assets.add(Mesh, createCubeMesh(1));
    const meshB = assets.add(Mesh, createCubeMesh(2));
    const matA = assets.add(Material, StandardMaterial({ baseColor: Color.linear(1, 0, 0, 1) }));
    const matB = assets.add(Material, StandardMaterial({ baseColor: Color.linear(0, 1, 0, 1) }));

    const rot90Y = Quat.fromAxisAngle(new Vec3(0, 1, 0), Math.PI / 2);
    const sceneData: GltfSceneData = {
      name: "TestRig",
      sceneIndex: 0,
      rootNodes: [0],
      nodes: [
        {
          name: "Chassis",
          parentIndex: -1,
          meshIndex: 0,
          translation: [10, 2, 0],
          rotation: [rot90Y.x, rot90Y.y, rot90Y.z, rot90Y.w],
          scale: [1, 1, 1],
          children: [1]
        },
        {
          name: "WheelMultiPrim",
          parentIndex: 0,
          meshIndex: 1,
          translation: [1, 0, 0],
          rotation: [0, 0, 0, 1],
          scale: [2, 2, 2],
          children: []
        }
      ],
      meshes: [
        { name: "Body", primitives: [{ mesh: meshA, material: matA }] },
        {
          name: "Wheel",
          primitives: [
            { mesh: meshA, material: matA },
            { mesh: meshB, material: matB }
          ]
        }
      ],
      materials: [matA, matB],
      textures: []
    };

    // 1. Imperative spawnGltfScene
    const spawned = spawnGltfScene(game.world, sceneData, {
      transform: Transform.fromXYZ(5, 0, 0)
    });
    game.frame(1 / 60);

    const chassis = spawned.nodesByName.get("Chassis")!;
    const wheel = spawned.nodesByName.get("WheelMultiPrim")!;
    expect(chassis).toBeDefined();
    expect(wheel).toBeDefined();
    expect(game.world.targets(chassis, ChildOf)).toEqual([spawned.root]);
    expect(game.world.targets(wheel, ChildOf)).toEqual([chassis]);
    expect(game.world.get(chassis, GltfNodeName)?.name).toBe("Chassis");
    expect(game.world.get(chassis, Mesh3D)?.mesh).toBe(meshA);
    expect(game.world.get(chassis, MeshMaterial)?.material).toBe(matA);

    // Wheel has 2 primitives -> spawned as ChildOf(wheel) children
    const wheelChildren = game.world.sources(wheel, ChildOf);
    expect(wheelChildren.length).toBe(2);
    expect(game.world.get(wheelChildren[0]!, MeshMaterial)?.material).toBe(matA);
    expect(game.world.get(wheelChildren[1]!, MeshMaterial)?.material).toBe(matB);

    // World position of wheel: root(5,0,0) + chassis(10,2,0) + rot90Y((1,0,0) -> (0,0,-1)) = (15, 2, -1)
    const wheelGt = game.world.get(wheel, GlobalTransform)!.matrix.toMat4();
    expect(wheelGt.data[12]).toBeCloseTo(15, 4);
    expect(wheelGt.data[13]).toBeCloseTo(2, 4);
    expect(wheelGt.data[14]).toBeCloseTo(-1, 4);

    // Cascading despawn cleans up all children
    game.world.despawn(spawned.root);
    expect(game.world.alive(chassis)).toBe(false);
    expect(game.world.alive(wheel)).toBe(false);
    expect(game.world.alive(wheelChildren[0]!)).toBe(false);

    // 2. Declarative SceneRoot auto-spawning in PostUpdate before TransformPropagateSet
    const sceneHandle = assets.add(GltfScene, sceneData);
    const rootEntity = game.world.spawn(SceneRoot({ scene: sceneHandle }), Transform.fromXYZ(0, 10, 0));
    game.frame(1 / 60);

    const rootChildren = game.world.sources(rootEntity, ChildOf);
    expect(rootChildren.length).toBe(1);
    const autoChassis = rootChildren[0]!;
    const autoGt = game.world.get(autoChassis, GlobalTransform)!.matrix.toMat4();
    expect(autoGt.data[12]).toBeCloseTo(10, 4);
    expect(autoGt.data[13]).toBeCloseTo(12, 4);
    expect(autoGt.data[14]).toBeCloseTo(0, 4);
  });
});

describe("native cgltf loader hardening, geometry, PBR materials, and scene round-trips", () => {
  it("safely rejects malformed, non-triangle, out-of-bounds, overflow, and cyclic glTF/GLB inputs", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "partsandpatterns-gltf-reject-"));
    try {
      const assetsDir = join(tmp, "assets");
      mkdirSync(assetsDir, { recursive: true });

      const pos3 = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
      const idxValid = new Uint16Array([0, 1, 2]);
      const idxOob = new Uint16Array([0, 1, 99]);
      const idxNotMul3 = new Uint16Array([0, 1, 2, 0]);

      const validPacked = concatAligned([
        new Uint8Array(pos3.buffer),
        new Uint8Array(idxValid.buffer)
      ]);
      const oobPacked = concatAligned([
        new Uint8Array(pos3.buffer),
        new Uint8Array(idxOob.buffer)
      ]);
      const nonMul3Packed = concatAligned([
        new Uint8Array(pos3.buffer),
        new Uint8Array(idxNotMul3.buffer)
      ]);

      // 1. Non-triangle topologies (POINTS=0, LINES=1, TRIANGLE_STRIP=5)
      for(const [name, mode] of [["points", 0], ["lines", 1], ["strip", 5]] as const) {
        const glb = buildGlb({
          asset: { version: "2.0" },
          buffers: [{ byteLength: validPacked.buffer.length }],
          bufferViews: [
            { buffer: 0, byteOffset: validPacked.offsets[0], byteLength: validPacked.lengths[0] },
            { buffer: 0, byteOffset: validPacked.offsets[1], byteLength: validPacked.lengths[1] }
          ],
          accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
            { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" }
          ],
          meshes: [{ primitives: [{ mode, attributes: { POSITION: 0 }, indices: 1 }] }]
        }, validPacked.buffer);
        writeFileSync(join(assetsDir, `bad-${name}.glb`), glb);
      }

      // 2. Out-of-bounds index (99 >= vcount 3)
      writeFileSync(join(assetsDir, "bad-oob.glb"), buildGlb({
        asset: { version: "2.0" },
        buffers: [{ byteLength: oobPacked.buffer.length }],
        bufferViews: [
          { buffer: 0, byteOffset: oobPacked.offsets[0], byteLength: oobPacked.lengths[0] },
          { buffer: 0, byteOffset: oobPacked.offsets[1], byteLength: oobPacked.lengths[1] }
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
          { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" }
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }]
      }, oobPacked.buffer));

      // 3. Index count not multiple of 3 (4 indices)
      writeFileSync(join(assetsDir, "bad-nonmul3.glb"), buildGlb({
        asset: { version: "2.0" },
        buffers: [{ byteLength: nonMul3Packed.buffer.length }],
        bufferViews: [
          { buffer: 0, byteOffset: nonMul3Packed.offsets[0], byteLength: nonMul3Packed.lengths[0] },
          { buffer: 0, byteOffset: nonMul3Packed.offsets[1], byteLength: nonMul3Packed.lengths[1] }
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
          { bufferView: 1, componentType: 5123, count: 4, type: "SCALAR" }
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }]
      }, nonMul3Packed.buffer));

      // 4. Huge accessor count overflow against tiny buffer (cgltf_validate + pre-validation)
      writeFileSync(join(assetsDir, "bad-overflow.glb"), buildGlb({
        asset: { version: "2.0" },
        buffers: [{ byteLength: validPacked.buffer.length }],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: validPacked.lengths[0] }
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 0x3fffffff, type: "VEC3" }
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
      }, validPacked.buffer));

      // 5. Unbacked accessor with huge vertex count (no bufferView, tests safe cap / checked arithmetic)
      writeFileSync(join(assetsDir, "bad-unbacked-huge.glb"), buildGlb({
        asset: { version: "2.0" },
        accessors: [
          { componentType: 5126, count: 0x3fffffff, type: "VEC3" }
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }]
      }));

      // 6. Cyclic node hierarchy
      writeFileSync(join(assetsDir, "bad-cycle.glb"), buildGlb({
        asset: { version: "2.0" },
        scenes: [{ nodes: [0] }],
        nodes: [
          { name: "A", children: [1] },
          { name: "B", children: [0] }
        ]
      }));

      // 7. Truncated garbage bytes
      writeFileSync(join(assetsDir, "bad-truncated.glb"), new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]));

      const coreSrc = join(import.meta.dir, "..", "src");
      const res = await runNativeBundle(tmp, `
import { createGame, mountNativeApp, Startup, system, Update } from "${join(coreSrc, "app", "index.ts")}";
import { AssetFeature, AssetServer } from "${join(coreSrc, "assets", "index.ts")}";
import { GltfScene, Mesh, RenderFeature } from "${join(coreSrc, "render", "index.ts")}";
import { TransformFeature } from "${join(coreSrc, "transform", "index.ts")}";

const meshCases = [
  "bad-points.glb#Mesh0",
  "bad-lines.glb#Mesh0",
  "bad-strip.glb#Mesh0",
  "bad-oob.glb#Mesh0",
  "bad-nonmul3.glb#Mesh0",
  "bad-overflow.glb#Mesh0",
  "bad-unbacked-huge.glb#Mesh0",
  "bad-truncated.glb#Mesh0"
];

const meshHandles = [];
let cycleHandle = 0;
let done = false;
const results = {};

const game = createGame({ mode: "release" })
  .use(AssetFeature)
  .use(TransformFeature)
  .use(RenderFeature)
  .addSystem(Startup, system({ assets: AssetServer }, ({ assets }) => {
    for(const p of meshCases) {
      meshHandles.push([p, assets.load(Mesh, p)]);
    }
    cycleHandle = assets.load(GltfScene, "bad-cycle.glb");
  }))
  .addSystem(Update, system({ assets: AssetServer }, ({ assets }) => {
    if(done) return;
    let allSettled = true;
    for(const [p, h] of meshHandles) {
      const st = assets.loadState(Mesh, h);
      if(st === "loading") allSettled = false;
      else results[p] = st;
    }
    const cst = assets.loadState(GltfScene, cycleHandle);
    if(cst === "loading") allSettled = false;
    else results["bad-cycle.glb"] = cst;
    if(allSettled) done = true;
  }));

const hooks = mountNativeApp(game);
const origShutdown = hooks.onShutdown;
hooks.onShutdown = () => {
  origShutdown();
  console.log(JSON.stringify(results));
};
`, { appMode: true, frames: 12 });

      expect(res.exitCode).toBe(0);
      const parsed = JSON.parse(res.stdout) as Record<string, string>;
      for(const key of [
        "bad-points.glb#Mesh0",
        "bad-lines.glb#Mesh0",
        "bad-strip.glb#Mesh0",
        "bad-oob.glb#Mesh0",
        "bad-nonmul3.glb#Mesh0",
        "bad-overflow.glb#Mesh0",
        "bad-unbacked-huge.glb#Mesh0",
        "bad-truncated.glb#Mesh0",
        "bad-cycle.glb"
      ]) {
        expect(parsed[key]).toBe("failed");
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("generates missing normals & tangents, merges multi-primitive meshes, and loads embedded & external PBR scenes", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "partsandpatterns-gltf-full-"));
    try {
      const assetsDir = join(tmp, "assets");
      const texDir = join(assetsDir, "textures");
      mkdirSync(texDir, { recursive: true });

      // Embedded 2x2 red PNG + external 2x2 green PNG + data-URI 2x2 blue PNG
      const redPng = makeSolidPng(2, 2, [220, 40, 30, 255]);
      const greenPng = makeSolidPng(2, 2, [30, 210, 50, 255]);
      const bluePng = makeSolidPng(2, 2, [20, 60, 240, 255]);
      writeFileSync(join(texDir, "albedo.png"), greenPng);

      // Primitive 0: XY quad facing +Z with UVs, NO NORMAL, NO TANGENT (tests normal + tangent generation)
      const q0Pos = new Float32Array([
        0,
        0,
        0,
        2,
        0,
        0,
        2,
        2,
        0,
        0,
        2,
        0
      ]);
      const q0Uv = new Float32Array([
        0,
        0,
        1,
        0,
        1,
        1,
        0,
        1
      ]);
      const q0Idx = new Uint16Array([0, 1, 2, 0, 2, 3]);

      // Primitive 1: XZ triangle facing +Y, NO NORMAL, NO UV, NO TANGENT
      const q1Pos = new Float32Array([
        0,
        0,
        1,
        1,
        0,
        1,
        0,
        0,
        0
      ]);
      const q1Idx = new Uint16Array([0, 1, 2]);

      const packed = concatAligned([
        new Uint8Array(q0Pos.buffer),
        new Uint8Array(q0Uv.buffer),
        new Uint8Array(q0Idx.buffer),
        new Uint8Array(q1Pos.buffer),
        new Uint8Array(q1Idx.buffer),
        redPng,
        new Uint8Array([2]),
        new Uint8Array(new Float32Array([0, -0.5, 0.25]).buffer)
      ]);

      // Authored 4x4 matrix for ChildMatrixNode: translation (0, 5, 0), scale (2, 2, 2)
      const childMat = [
        2,
        0,
        0,
        0,
        0,
        2,
        0,
        0,
        0,
        0,
        2,
        0,
        0,
        5,
        0,
        1
      ];

      const embeddedGlb = buildGlb({
        asset: { version: "2.0" },
        scene: 0,
        scenes: [{ name: "MainScene", nodes: [0] }],
        nodes: [
          {
            name: "RootNode",
            translation: [3, 1, -2],
            children: [1]
          },
          {
            name: "ChildMatrixNode",
            matrix: childMat,
            mesh: 0
          }
        ],
        buffers: [{ byteLength: packed.buffer.length }],
        bufferViews: [
          { buffer: 0, byteOffset: packed.offsets[0], byteLength: packed.lengths[0], target: 34962 },
          { buffer: 0, byteOffset: packed.offsets[1], byteLength: packed.lengths[1], target: 34962 },
          { buffer: 0, byteOffset: packed.offsets[2], byteLength: packed.lengths[2], target: 34963 },
          { buffer: 0, byteOffset: packed.offsets[3], byteLength: packed.lengths[3], target: 34962 },
          { buffer: 0, byteOffset: packed.offsets[4], byteLength: packed.lengths[4], target: 34963 },
          { buffer: 0, byteOffset: packed.offsets[5], byteLength: packed.lengths[5] },
          { buffer: 0, byteOffset: packed.offsets[6], byteLength: packed.lengths[6] },
          { buffer: 0, byteOffset: packed.offsets[7], byteLength: packed.lengths[7] }
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [0, 0, 0], max: [2, 2, 0] },
          { bufferView: 1, componentType: 5126, count: 4, type: "VEC2" },
          { bufferView: 2, componentType: 5123, count: 6, type: "SCALAR" },
          { bufferView: 3, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 0, 1] },
          { bufferView: 4, componentType: 5123, count: 3, type: "SCALAR" },
          {
            componentType: 5126,
            count: 4,
            type: "VEC3",
            min: [0, -0.5, 0],
            max: [0, 0, 0.25],
            sparse: { count: 1, indices: { bufferView: 6, componentType: 5121 }, values: { bufferView: 7 } }
          }
        ],
        images: [
          { name: "EmbeddedRed", bufferView: 5, mimeType: "image/png" }
        ],
        textures: [
          { source: 0 }
        ],
        materials: [
          {
            name: "RedMetal",
            pbrMetallicRoughness: {
              baseColorFactor: [0.8, 0.2, 0.1, 0.75],
              metallicFactor: 0.9,
              roughnessFactor: 0.25,
              baseColorTexture: { index: 0 }
            },
            emissiveFactor: [0.1, 0.2, 0.3],
            alphaMode: "BLEND",
            doubleSided: true
          },
          {
            name: "MatteUnlit",
            pbrMetallicRoughness: {
              baseColorFactor: [0.4, 0.5, 0.6, 1.0],
              metallicFactor: 0.0,
              roughnessFactor: 0.85
            },
            alphaMode: "MASK",
            alphaCutoff: 0.35
          }
        ],
        meshes: [
          {
            name: "MultiPrimMesh",
            primitives: [
              { attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0, targets: [{ POSITION: 5 }] },
              { attributes: { POSITION: 3 }, indices: 4, material: 1, targets: [{ NORMAL: 3, TANGENT: 3 }] }
            ]
          }
        ]
      }, packed.buffer);

      writeFileSync(join(assetsDir, "embedded-scene.glb"), embeddedGlb);

      // External .gltf with external .bin + external .png + data: URI .png
      const extBin = concatAligned([
        new Uint8Array(q0Pos.buffer),
        new Uint8Array(q0Uv.buffer),
        new Uint8Array(q0Idx.buffer)
      ]);
      writeFileSync(join(assetsDir, "ext-mesh.bin"), extBin.buffer);
      const blueB64 = Buffer.from(bluePng).toString("base64");
      const extGltf = {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [{ name: "ExtScene", nodes: [0] }],
        nodes: [{ name: "ExtQuad", mesh: 0, translation: [1, 2, 3] }],
        buffers: [{ uri: "ext-mesh.bin", byteLength: extBin.buffer.length }],
        bufferViews: [
          { buffer: 0, byteOffset: extBin.offsets[0], byteLength: extBin.lengths[0], target: 34962 },
          { buffer: 0, byteOffset: extBin.offsets[1], byteLength: extBin.lengths[1], target: 34962 },
          { buffer: 0, byteOffset: extBin.offsets[2], byteLength: extBin.lengths[2], target: 34963 }
        ],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 4, type: "VEC3" },
          { bufferView: 1, componentType: 5126, count: 4, type: "VEC2" },
          { bufferView: 2, componentType: 5123, count: 6, type: "SCALAR" }
        ],
        images: [
          { name: "ExternalGreen", uri: "textures/albedo.png" },
          { name: "DataBlue", uri: `data:image/png;base64,${blueB64}` }
        ],
        textures: [{ source: 0 }, { source: 1 }],
        materials: [
          {
            name: "ExtPbr",
            pbrMetallicRoughness: {
              baseColorFactor: [1, 1, 1, 1],
              metallicFactor: 0.5,
              roughnessFactor: 0.4,
              baseColorTexture: { index: 0 }
            },
            emissiveTexture: { index: 1 }
          }
        ],
        meshes: [
          {
            name: "ExtQuadMesh",
            primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }]
          }
        ]
      };
      writeFileSync(join(assetsDir, "external-scene.gltf"), JSON.stringify(extGltf));

      const coreSrc = join(import.meta.dir, "..", "src");
      const res = await runNativeBundle(tmp, `
import { createGame, mountNativeApp, PostUpdate, Startup, system, Update } from "${join(coreSrc, "app", "index.ts")}";
import { AssetFeature, Assets, AssetServer } from "${join(coreSrc, "assets", "index.ts")}";
import {
  GltfNodeName,
  GltfScene,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  RenderFeature,
  SceneRoot,
  Texture
} from "${join(coreSrc, "render", "index.ts")}";
import { ChildOf, GlobalTransform, TransformFeature } from "${join(coreSrc, "transform", "index.ts")}";

let mergedMeshH = 0;
let prim0H = 0;
let prim1H = 0;
let embSceneH = 0;
let extSceneH = 0;
let embRoot = 0;
let output = null;

const errors = [];

const game = createGame({ mode: "release" })
  .use(AssetFeature)
  .use(TransformFeature)
  .use(RenderFeature)
  .addSystem(Startup, system({ assets: AssetServer }, ({ assets }) => {
    mergedMeshH = assets.load(Mesh, "embedded-scene.glb#Mesh0");
    prim0H = assets.load(Mesh, "embedded-scene.glb#Mesh0.0");
    prim1H = assets.load(Mesh, "embedded-scene.glb#Mesh0/Primitive1");
    embSceneH = assets.load(GltfScene, "embedded-scene.glb");
    extSceneH = assets.load(GltfScene, "external-scene.gltf");
    assets.ready(Mesh, mergedMeshH).catch(e => errors.push("merged:" + e.message));
    assets.ready(Mesh, prim0H).catch(e => errors.push("prim0:" + e.message));
    assets.ready(Mesh, prim1H).catch(e => errors.push("prim1:" + e.message));
    assets.ready(GltfScene, embSceneH).catch(e => errors.push("emb:" + e.message));
    assets.ready(GltfScene, extSceneH).catch(e => errors.push("ext:" + e.message));
    embRoot = game.world.spawn(SceneRoot({ scene: embSceneH }));
  }))
  .addSystem(Update, system(
    {
      meshes: Assets(Mesh),
      materials: Assets(Material),
      textures: Assets(Texture),
      scenes: Assets(GltfScene)
    },
    ({ meshes, materials, textures, scenes }) => {
      if(output) return;
      const merged = meshes.get(mergedMeshH);
      const p0 = meshes.get(prim0H);
      const p1 = meshes.get(prim1H);
      const embScene = scenes.get(embSceneH);
      const extScene = scenes.get(extSceneH);
      if(!merged || !p0 || !p1 || !embScene || !extScene) return;

      const rootKids = game.world.sources(embRoot, ChildOf);
      if(rootKids.length === 0) return;

      const rootNodeEnt = rootKids[0];
      const childNodeEnt = game.world.sources(rootNodeEnt, ChildOf)[0];
      const primEnts = game.world.sources(childNodeEnt, ChildOf);
      const childGt = game.world.get(childNodeEnt, GlobalTransform).matrix.toMat4();

      const mat0 = materials.get(embScene.materials[0]);
      const mat1 = materials.get(embScene.materials[1]);
      const embTex = textures.get(mat0.baseColorTexture);

      const extMat0 = materials.get(extScene.materials[0]);
      const extBaseTex = textures.get(extMat0.baseColorTexture);
      const extEmissiveTex = textures.get(extMat0.emissiveTexture);

      output = {
        mergedVerts: merged.vertexCount,
        positionDelta: Array.from(p0.morphTargets[0].positions),
        sceneDelta: Array.from(meshes.get(embScene.meshes[0].primitives[0].mesh).morphTargets[0].positions),
        mergedDelta: Array.from(merged.morphTargets[0].positions),
        mergedNormals: Array.from(merged.morphTargets[0].normals),
        tangentDelta: Array.from(p1.morphTargets[0].tangents),
        noMorph: !meshes.get(extScene.meshes[0].primitives[0].mesh).morphTargets,
        mergedIndices: merged.indexCount,
        p0Verts: p0.vertexCount,
        p0Normal0: [p0.normals[0], p0.normals[1], p0.normals[2]],
        p0Tangent0: [p0.tangents[0], p0.tangents[1], p0.tangents[2], p0.tangents[3]],
        p1Verts: p1.vertexCount,
        p1Normal0: [p1.normals[0], p1.normals[1], p1.normals[2]],
        p1TangentLen: Math.hypot(p1.tangents[0], p1.tangents[1], p1.tangents[2]),
        rootNodeName: game.world.get(rootNodeEnt, GltfNodeName).name,
        childNodeName: game.world.get(childNodeEnt, GltfNodeName).name,
        childWorldPos: [childGt.data[12], childGt.data[13], childGt.data[14]],
        childWorldScaleX: Math.hypot(childGt.data[0], childGt.data[1], childGt.data[2]),
        primChildCount: primEnts.length,
        prim0Mat: game.world.get(primEnts[0], MeshMaterial).material === embScene.materials[0],
        prim1Mat: game.world.get(primEnts[1], MeshMaterial).material === embScene.materials[1],
        mat0: {
          r: mat0.baseColor.r,
          g: mat0.baseColor.g,
          b: mat0.baseColor.b,
          a: mat0.baseColor.a,
          metallic: mat0.metallic,
          roughness: mat0.roughness,
          alphaMode: mat0.alphaMode,
          doubleSided: mat0.doubleSided,
          emissiveB: mat0.emissive.b
        },
        mat1: {
          alphaMode: mat1.alphaMode,
          alphaCutoff: mat1.alphaCutoff
        },
        embTexPixel: [embTex.width, embTex.height, embTex.pixels[0], embTex.pixels[1], embTex.pixels[2], embTex.pixels[3]],
        extBaseTexPixel: [extBaseTex.width, extBaseTex.height, extBaseTex.pixels[0], extBaseTex.pixels[1], extBaseTex.pixels[2], extBaseTex.pixels[3]],
        extEmissiveTexPixel: [extEmissiveTex.width, extEmissiveTex.height, extEmissiveTex.pixels[0], extEmissiveTex.pixels[1], extEmissiveTex.pixels[2], extEmissiveTex.pixels[3]]
      };
    }
  ));

const hooks = mountNativeApp(game);
const origShutdown = hooks.onShutdown;
hooks.onShutdown = () => {
  origShutdown();
  if(!output) throw new Error("Expected glTF output, errors=" + JSON.stringify(errors));
  console.log(JSON.stringify(output));
};
`, { appMode: true, frames: 12 });

      if(res.exitCode !== 0) {
        throw new Error(`Native run failed (${res.exitCode}): ${res.stderr}`);
      }
      const data = JSON.parse(res.stdout);

      // Multi-primitive merged mesh (#Mesh0) and individual primitives (#Mesh0.0 / #Mesh0/Primitive1)
      const delta = [0, 0, 0, 0, 0, 0, 0, -0.5, 0.25, 0, 0, 0];
      expect(data.positionDelta).toEqual(delta);
      expect(data.sceneDelta).toEqual(delta);
      expect(data.mergedDelta).toEqual([...delta, ...new Float32Array(9)]);
      expect(data.mergedNormals).toEqual([...new Float32Array(12), ...q1Pos]);
      expect(data.tangentDelta).toEqual(Array.from(q1Pos));
      expect(data.noMorph).toBe(true);
      expect(data.mergedVerts).toBe(7);
      expect(data.mergedIndices).toBe(9);
      expect(data.p0Verts).toBe(4);
      expect(data.p1Verts).toBe(3);

      // Generated normals: XY quad -> (0, 0, 1), XZ tri -> (0, 1, 0)
      expect(data.p0Normal0[0]).toBeCloseTo(0, 4);
      expect(data.p0Normal0[1]).toBeCloseTo(0, 4);
      expect(data.p0Normal0[2]).toBeCloseTo(1, 4);
      expect(data.p1Normal0[0]).toBeCloseTo(0, 4);
      expect(data.p1Normal0[1]).toBeCloseTo(1, 4);
      expect(data.p1Normal0[2]).toBeCloseTo(0, 4);

      // Generated tangents: XY quad with U along +X -> tangent (1, 0, 0, +1)
      expect(data.p0Tangent0[0]).toBeCloseTo(1, 4);
      expect(data.p0Tangent0[1]).toBeCloseTo(0, 4);
      expect(data.p0Tangent0[2]).toBeCloseTo(0, 4);
      expect(Math.abs(data.p0Tangent0[3])).toBeCloseTo(1, 4);
      // Fallback tangent without UVs is still unit length
      expect(data.p1TangentLen).toBeCloseTo(1, 4);

      // Hierarchy & authored transforms (RootNode [3,1,-2] + ChildMatrixNode [0,5,0] scale 2 -> world [3,6,-2])
      expect(data.rootNodeName).toBe("RootNode");
      expect(data.childNodeName).toBe("ChildMatrixNode");
      expect(data.childWorldPos[0]).toBeCloseTo(3, 4);
      expect(data.childWorldPos[1]).toBeCloseTo(6, 4);
      expect(data.childWorldPos[2]).toBeCloseTo(-2, 4);
      expect(data.childWorldScaleX).toBeCloseTo(2, 4);
      expect(data.primChildCount).toBe(2);
      expect(data.prim0Mat).toBe(true);
      expect(data.prim1Mat).toBe(true);

      // PBR materials
      expect(data.mat0.r).toBeCloseTo(0.8, 3);
      expect(data.mat0.g).toBeCloseTo(0.2, 3);
      expect(data.mat0.b).toBeCloseTo(0.1, 3);
      expect(data.mat0.a).toBeCloseTo(0.75, 3);
      expect(data.mat0.metallic).toBeCloseTo(0.9, 3);
      expect(data.mat0.roughness).toBeCloseTo(0.25, 3);
      expect(data.mat0.alphaMode).toBe("blend");
      expect(data.mat0.doubleSided).toBe(true);
      expect(data.mat0.emissiveB).toBeCloseTo(0.3, 3);
      expect(data.mat1.alphaMode).toBe("mask");
      expect(data.mat1.alphaCutoff).toBeCloseTo(0.35, 3);

      // Decoded embedded, external, and data-URI PNG textures
      expect(data.embTexPixel).toEqual([2, 2, 220, 40, 30, 255]);
      expect(data.extBaseTexPixel).toEqual([2, 2, 30, 210, 50, 255]);
      expect(data.extEmissiveTexPixel).toEqual([2, 2, 20, 60, 240, 255]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("loads a real multi-part production .glb (vehicle-truck-red.glb) as a GltfScene hierarchy", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "partsandpatterns-gltf-real-"));
    try {
      const assetsDir = join(tmp, "assets");
      mkdirSync(join(assetsDir, "Textures"), { recursive: true });
      const repoRoot = join(import.meta.dir, "..", "..", "..");
      copyFileSync(
        join(repoRoot, "examples", "rally-racer-3d", "assets", "models", "vehicle-truck-red.glb"),
        join(assetsDir, "vehicle-truck-red.glb")
      );
      copyFileSync(
        join(repoRoot, "examples", "rally-racer-3d", "assets", "textures", "colormap.png"),
        join(assetsDir, "Textures", "colormap.png")
      );

      const coreSrc = join(import.meta.dir, "..", "src");
      const res = await runNativeBundle(tmp, `
import { createGame, mountNativeApp, Startup, system, Update } from "${join(coreSrc, "app", "index.ts")}";
import { AssetEvent, AssetFeature, Assets, AssetServer } from "${join(coreSrc, "assets", "index.ts")}";
import { GltfScene, Mesh, RenderFeature, SceneRoot } from "${join(coreSrc, "render", "index.ts")}";
import { ChildOf, TransformFeature } from "${join(coreSrc, "transform", "index.ts")}";

let sceneH = 0;
let subMeshH = 0;
let rootEnt = 0;
let summary = null;
const errors = [];

const game = createGame({ mode: "release" })
  .use(AssetFeature)
  .use(TransformFeature)
  .use(RenderFeature)
  .addSystem(Startup, system({ assets: AssetServer }, ({ assets }) => {
    sceneH = assets.load(GltfScene, "vehicle-truck-red.glb");
    subMeshH = assets.load(Mesh, "vehicle-truck-red.glb#Mesh0");
    assets.ready(GltfScene, sceneH).catch(e => errors.push("scene:" + e.message));
    assets.ready(Mesh, subMeshH).catch(e => errors.push("mesh:" + e.message));
    rootEnt = game.world.spawn(SceneRoot({ scene: sceneH }));
  }))
  .addSystem(Update, system({ scenes: Assets(GltfScene), meshes: Assets(Mesh) }, ({ scenes, meshes }) => {
    if(summary) return;
    const sc = scenes.get(sceneH);
    const m0 = meshes.get(subMeshH);
    if(!sc || !m0) return;
    const directChildren = game.world.sources(rootEnt, ChildOf);
    if(directChildren.length === 0) return;

    function countSubtree(e) {
      let c = 1;
      for(const kid of game.world.sources(e, ChildOf)) c += countSubtree(kid);
      return c;
    }

    summary = {
      nodeCount: sc.nodes.length,
      meshCount: sc.meshes.length,
      materialCount: sc.materials.length,
      textureCount: sc.textures.length,
      spawnedTreeEntities: countSubtree(rootEnt) - 1,
      subMesh0Verts: m0.vertexCount,
      subMesh0HasTangents: Boolean(m0.tangents && m0.tangents.length === m0.vertexCount * 4)
    };
  }));

const hooks = mountNativeApp(game);
const origShutdown = hooks.onShutdown;
hooks.onShutdown = () => {
  origShutdown();
  if(!summary) throw new Error("Real GLB scene failed to load: " + JSON.stringify(errors));
  console.log(JSON.stringify(summary));
};
`, { appMode: true, frames: 12 });

      if(res.exitCode !== 0) {
        throw new Error(`Native run failed (${res.exitCode}): ${res.stderr}`);
      }
      const s = JSON.parse(res.stdout);
      expect(s.nodeCount).toBeGreaterThan(1);
      expect(s.meshCount).toBeGreaterThan(1);
      expect(s.materialCount).toBeGreaterThan(0);
      expect(s.spawnedTreeEntities).toBeGreaterThanOrEqual(s.nodeCount);
      expect(s.subMesh0Verts).toBeGreaterThan(0);
      expect(s.subMesh0HasTangents).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

import { createGame } from "../../src/app/index.ts";
import { AssetFeature, AssetServer, Assets, NULL_HANDLE } from "../../src/assets/index.ts";
import { Color, Mat4 } from "../../src/math/index.ts";
import {
  createHeadlessPlatform,
  getNativeHostGlobal,
  PlatformResource,
  type NativeHostGpuBinding
} from "../../src/platform/index.ts";
import {
  Camera3D,
  CastShadows,
  createCubeMesh,
  CustomMaterial,
  DirectionalLight,
  GPU_DRAW_FLAG_DOUBLE_SIDED,
  HeadlessRenderBackend,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  NativeGpuRenderBackend,
  ReceiveShadows,
  RenderBackendResource,
  RenderFeature,
  RenderLayers,
  RenderStats,
  Shader,
  Skin,
  StandardMaterial,
  TemporalSampling,
  Texture,
  Visibility,
  type MeshData
} from "../../src/render/index.ts";
import { Transform, TransformFeature } from "../../src/transform/index.ts";

const host = getNativeHostGlobal();
if(!host?.extractPackedMeshes || !host?.sortPackedMeshes || !host?.gpu?.drawMeshes) {
  throw new Error("Missing native packed mesh bindings");
}

// 1. Validate RangeError guards on native bindings
function assertThrows(label: string, fn: () => void): void {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  if(!threw) throw new Error(`Expected throw for: ${label}`);
}

assertThrows("sortPackedMeshes short floats", () => {
  host.sortPackedMeshes!(2, new Float32Array(20), new Uint32Array(6));
});
assertThrows("sortPackedMeshes short meta", () => {
  host.sortPackedMeshes!(2, new Float32Array(40), new Uint32Array(3));
});
assertThrows("gpu.drawMeshes short buffers", () => {
  host.gpu!.drawMeshes!(1, new Float32Array(10), new Uint32Array(3), 1, new Float32Array(24), new Uint32Array(2), false);
});
assertThrows("extractPackedMeshes short mesh table bounds", () => {
  host.extractPackedMeshes!(
    1, false, false,
    new Float32Array(16), new Float32Array(4), new Uint8Array([1]), new Uint32Array([1]),
    new Float32Array(4), new Uint32Array([0]), new Uint32Array(2), null,
    new Float32Array(24), new Uint32Array([1]), 0, 1, 1, 0,
    new Float32Array(20), new Uint32Array(3), new Uint32Array(2), new Uint32Array(3),
    new Uint32Array(2), new Float32Array(4), // 2 handles needs 8 floats
    new Uint32Array([0]), new Uint32Array([0])
  );
});
assertThrows("extractPackedMeshes mismatched material table lengths", () => {
  host.extractPackedMeshes!(
    1, false, false,
    new Float32Array(16), new Float32Array(4), new Uint8Array([1]), new Uint32Array([1]),
    new Float32Array(4), new Uint32Array([0]), new Uint32Array(2), null,
    new Float32Array(24), new Uint32Array([1]), 0, 1, 1, 0,
    new Float32Array(20), new Uint32Array(3), new Uint32Array(2), new Uint32Array(3),
    new Uint32Array(2), new Float32Array(8),
    new Uint32Array(2), new Uint32Array(1)
  );
});
assertThrows("extractPackedMeshes empty material meta", () => {
  host.extractPackedMeshes!(
    1, false, false,
    new Float32Array(16), new Float32Array(4), new Uint8Array([1]), new Uint32Array([1]),
    new Float32Array(4), new Uint32Array([0]), new Uint32Array(0), null,
    new Float32Array(24), new Uint32Array([1]), 0, 1, 1, 0,
    new Float32Array(20), new Uint32Array(3), new Uint32Array(2), new Uint32Array(3),
    new Uint32Array(2), new Float32Array(8),
    new Uint32Array([0]), new Uint32Array([0])
  );
});
if(host.gpu.drawMeshes(0, new Float32Array(0), new Uint32Array(0), 0, new Float32Array(0), new Uint32Array(0), false) !== 0) {
  throw new Error("Expected 0 tris for empty drawMeshes");
}

// 2. Capture & compare canonical draws between packed path and JS fallback path
interface RecordedDraw {
  cam: number,
  meshId: number,
  baseTexId: number,
  castShadows: boolean,
  drawFlags: number,
  model: number[],
  material: number[],
  mapIds: number[]
}

function round(v: number): number {
  return Object.is(v, -0) ? 0 : Math.round(v * 1e5) / 1e5;
}

function makeRecorderGpu(withDrawMeshes: boolean) {
  const draws: RecordedDraw[] = [];
  const bulkMetaLog: Array<{ cam: number, meta: number[] }> = [];
  let camIdx = -1;
  let drawMeshCalls = 0;
  let drawMeshesCalls = 0;
  const meshTris = new Map<number, number>();

  const binding: NativeHostGpuBinding = {
    isAvailable: () => true,
    uploadMesh: (id, _v, indices) => {
      meshTris.set(id, Math.floor(indices.length / 3));
      return true;
    },
    uploadTexture: () => true,
    shaderFormat: () => "spirv",
    uploadShader: () => true,
    drawCustom: () => true,
    deleteMesh: () => true,
    deleteTexture: () => true,
    beginFrame: () => {
      draws.length = 0;
      bulkMetaLog.length = 0;
      camIdx = 0;
      drawMeshCalls = 0;
      drawMeshesCalls = 0;
      return true;
    },
    beginCamera: () => {
      camIdx++;
      return true;
    },
    setTemporalView: () => {},
    drawMesh: (meshId, model, material, baseTexId = 0, castShadows = false, drawFlags = 0) => {
      drawMeshCalls++;
      const words = new Uint32Array(material.buffer, material.byteOffset, Math.min(24, material.length));
      draws.push({
        cam: camIdx,
        meshId: meshId >>> 0,
        baseTexId: baseTexId >>> 0,
        castShadows: Boolean(castShadows),
        drawFlags: drawFlags >>> 0,
        model: Array.from(model.subarray(0, 16), round),
        material: Array.from(material.subarray(0, 20), round),
        mapIds: words.length >= 24 ? [words[20]!, words[21]!, words[22]!, words[23]!] : [0, 0, 0, 0]
      });
    },
    drawGizmoLines: () => {},
    endFrame: () => 0
  };

  if(withDrawMeshes) {
    binding.drawMeshes = (count, pf, pm, matCount, mf, mm, shadowsEnabled) => {
      drawMeshesCalls++;
      bulkMetaLog.push({ cam: camIdx, meta: Array.from(pm.subarray(0, count * 3)) });
      const words = new Uint32Array(mf.buffer, mf.byteOffset, mf.length);
      let tris = 0;
      for(let i = 0; i < count; i++) {
        const fOff = i * 20;
        const mOff = i * 3;
        const meshId = pm[mOff]! >>> 0;
        const matIdx = pm[mOff + 1]! >>> 0;
        const rawFlags = pm[mOff + 2]! >>> 0;
        if(matIdx >= matCount) continue;
        const mfOff = matIdx * 24;
        const mat = Array.from(mf.subarray(mfOff, mfOff + 20), round);
        mat[0] = round(mf[mfOff]! * pf[fOff + 16]!);
        mat[1] = round(mf[mfOff + 1]! * pf[fOff + 17]!);
        mat[2] = round(mf[mfOff + 2]! * pf[fOff + 18]!);
        mat[3] = round(mf[mfOff + 3]! * pf[fOff + 19]!);
        mat[10] = shadowsEnabled && (rawFlags & 2) !== 0 ? 1 : 0;
        const drawFlags = (rawFlags & 1) ? GPU_DRAW_FLAG_DOUBLE_SIDED : 0;
        draws.push({
          cam: camIdx,
          meshId,
          baseTexId: mm[matIdx * 2]! >>> 0,
          castShadows: false,
          drawFlags,
          model: Array.from(pf.subarray(fOff, fOff + 16), round),
          material: mat,
          mapIds: [words[mfOff + 20]!, words[mfOff + 21]!, words[mfOff + 22]!, words[mfOff + 23]!]
        });
        tris += meshTris.get(meshId) ?? 0;
      }
      return tris;
    };
  }

  return {
    binding,
    draws,
    bulkMetaLog,
    getCounts: () => ({ drawMeshCalls, drawMeshesCalls })
  };
}

function makeSkinnedCube(size: number): MeshData {
  const base = createCubeMesh(size);
  const vc = base.vertexCount;
  const joints = new Uint16Array(vc * 4);
  const weights = new Float32Array(vc * 4);
  for(let i = 0; i < vc; i++) weights[i * 4] = 1;
  return { ...base, joints, weights };
}

function canonicalize(draws: RecordedDraw[]): string[] {
  return draws
    .map(d => JSON.stringify(d))
    .sort();
}

function runScene(usePacked: boolean, withTemporalCam: boolean) {
  const origExtract = host!.extractPackedMeshes;
  const origSort = host!.sortPackedMeshes;
  if(!usePacked) {
    Object.assign(host!, { extractPackedMeshes: undefined, sortPackedMeshes: undefined });
  }
  const recorder = makeRecorderGpu(usePacked);
  const game = createGame({ mode: "release", warnWriteAmbiguities: false });
  game.insertResource(PlatformResource, createHeadlessPlatform({ width: 800, height: 600 }));
  game.insertResource(RenderBackendResource, new NativeGpuRenderBackend(recorder.binding));
  game.use(AssetFeature).use(TransformFeature).use(RenderFeature).start();

  const world = game.world;
  const assets = world.requireResource(AssetServer);
  const texBase = assets.add(Texture, { width: 1, height: 1, pixels: new Uint8Array([255, 0, 0, 255]) });
  const texNormal = assets.add(Texture, { width: 1, height: 1, pixels: new Uint8Array([128, 128, 255, 255]) });
  const texMR = assets.add(Texture, { width: 1, height: 1, pixels: new Uint8Array([0, 200, 100, 255]) });
  const texAO = assets.add(Texture, { width: 1, height: 1, pixels: new Uint8Array([220, 220, 220, 255]) });
  const texEmissive = assets.add(Texture, { width: 1, height: 1, pixels: new Uint8Array([50, 100, 150, 255]) });

  const meshA = assets.add(Mesh, createCubeMesh(1));
  const meshB = assets.add(Mesh, createCubeMesh(0.5));
  const staleMesh = assets.add(Mesh, createCubeMesh(0.75));
  const skinnedMesh = assets.add(Mesh, makeSkinnedCube(0.8));

  const meshStore = world.requireResource(Assets(Mesh));
  const matStore = world.requireResource(Assets(Material));

  const matPbr = assets.add(Material, StandardMaterial({
    baseColor: Color.linear(0.8, 0.4, 0.2, 1),
    emissive: Color.linear(0.1, 0.2, 0.3, 1),
    metallic: 0.75,
    roughness: 0.25,
    baseColorTexture: texBase,
    normalTexture: texNormal,
    normalScale: 1.5,
    metallicRoughnessTexture: texMR,
    occlusionTexture: texAO,
    occlusionStrength: 0.6,
    emissiveTexture: texEmissive,
    doubleSided: false
  }));
  const matMutable = assets.add(Material, StandardMaterial({
    baseColor: Color.linear(0.1, 0.2, 0.3, 1),
    roughness: 0.5
  }));
  const staleMat = assets.add(Material, StandardMaterial({
    baseColor: Color.linear(0.9, 0.1, 0.1, 1)
  }));
  const matMaskDS = assets.add(Material, StandardMaterial({
    baseColor: Color.linear(0.3, 0.9, 0.5, 1),
    alphaMode: "mask",
    alphaCutoff: 0.37,
    doubleSided: true,
    unlit: true
  }));
  const matBlend = assets.add(Material, StandardMaterial({
    baseColor: Color.linear(0.2, 0.5, 1, 0.5),
    alphaMode: "blend"
  }));
  const matAdd = assets.add(Material, StandardMaterial({
    baseColor: Color.linear(1, 0.5, 0.1, 0.7),
    alphaMode: "additive"
  }));
  const dummyShader = assets.add(Shader, {
    kind: "graphics",
    code: { spirv: [0] },
    vertex: { spirv: [0] },
    uniformBytes: 0,
    threads: [0, 0, 0],
    textures: 0,
    inputs: [],
    outputs: []
  });
  const matCustom = assets.add(Material, CustomMaterial({ shader: dummyShader }));

  // Camera 0: sees layers 0b011 (normal)
  world.spawn(Camera3D({ order: 0 }), Transform.fromXYZ(0, 0, 10), RenderLayers({ mask: 0b011 }));
  // Camera 1: sees layers 0b110 (optionally with TemporalSampling!)
  if(withTemporalCam) {
    world.spawn(Camera3D({ order: 1 }), Transform.fromXYZ(0, 0, 12), RenderLayers({ mask: 0b110 }), TemporalSampling({ debugView: "motion" }));
  } else {
    world.spawn(Camera3D({ order: 1 }), Transform.fromXYZ(0, 0, 12), RenderLayers({ mask: 0b110 }));
  }

  // Directional shadow light so shadowsEnabled === true
  world.spawn(DirectionalLight({ shadows: true, illuminance: 10000 }), Transform.fromXYZ(5, 10, 5));

  // Ordinary opaque meshes (eligible for bulk path) — deliberately unsorted order!
  world.spawn(Mesh3D({ mesh: meshB }), MeshMaterial({ material: matMaskDS, tint: Color.linear(0.5, 1, 0.5, 1) }), Transform.fromXYZ(-2, 0, 0), ReceiveShadows);
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: matPbr, tint: Color.linear(0.9, 0.8, 0.7, 1) }), Transform.fromXYZ(0, 0, 0), ReceiveShadows);
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: matPbr }), Transform.fromXYZ(1, 0, 0)); // no ReceiveShadows
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: matMaskDS }), Transform.fromXYZ(2, 0, 0), RenderLayers({ mask: 0b010 })); // both cams
  world.spawn(Mesh3D({ mesh: meshB }), MeshMaterial({ material: matPbr }), Transform.fromXYZ(-1, 1, 0), RenderLayers({ mask: 0b100 })); // cam 1 only
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: matPbr }), Transform.fromXYZ(0, 0, 50)); // behind cameras (culled)
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: matPbr }), Transform.fromXYZ(0, 0, 0), Visibility({ mode: "hidden" })); // hidden
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: 99999 as any }), Transform.fromXYZ(3, 0, 0)); // missing material -> FALLBACK_MATERIAL
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: NULL_HANDLE }), Transform.fromXYZ(3.5, 0, 0)); // NULL_HANDLE material -> FALLBACK_MATERIAL
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: staleMat }), Transform.fromXYZ(4, 0, 0)); // stale/reused slot material -> FALLBACK_MATERIAL
  world.spawn(Mesh3D({ mesh: NULL_HANDLE }), MeshMaterial({ material: matPbr }), Transform.fromXYZ(4.5, 0, 0)); // NULL_HANDLE mesh -> skipped
  world.spawn(Mesh3D({ mesh: staleMesh }), MeshMaterial({ material: matPbr }), Transform.fromXYZ(5, 0, 0)); // stale/reused slot mesh -> skipped
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: matMutable }), Transform.fromXYZ(-3, 0, 0)); // mutated in-place below

  // Special meshes (must stay on JS drawMesh path without pulling ordinary meshes off bulk path)
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: matBlend }), Transform.fromXYZ(0, 2, 0));
  world.spawn(Mesh3D({ mesh: meshB }), MeshMaterial({ material: matAdd }), Transform.fromXYZ(1, 2, 0));
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: matPbr }), Transform.fromXYZ(-2, -1, 0), CastShadows, ReceiveShadows);
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: matPbr }), Transform.fromXYZ(0, 0, 50), CastShadows); // offscreen shadow caster
  world.spawn(Mesh3D({ mesh: skinnedMesh }), MeshMaterial({ material: matPbr }), Transform.fromXYZ(2, -1, 0), Skin({ matrices: new Float32Array(Mat4.identity().data) }));
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: matPbr }), Transform.fromXYZ(2.5, -1, 0), Skin({ matrices: null }));
  world.spawn(Mesh3D({ mesh: meshA }), MeshMaterial({ material: matCustom }), Transform.fromXYZ(-1, -2, 0));

  // Remove and reuse slots so stale handles collide in slot index with a newer generation!
  meshStore.remove(staleMesh);
  const reusedMesh = assets.add(Mesh, createCubeMesh(0.4));
  matStore.remove(staleMat);
  const reusedMat = assets.add(Material, StandardMaterial({ baseColor: Color.linear(0.2, 0.8, 0.9, 1) }));
  world.spawn(Mesh3D({ mesh: reusedMesh }), MeshMaterial({ material: reusedMat }), Transform.fromXYZ(-3.5, 0, 0));

  // Frame 1: matMutable is opaque (drawn via bulk drawMeshes)
  game.frame(1 / 60);
  const frame1Stats = { ...game.world.requireResource(RenderStats) };
  const frame1Counts = recorder.getCounts();
  const frame1Draws = canonicalize(recorder.draws);

  // Mutate matMutable in-place WITHOUT calling getMut() (changes color AND transitions to transparent blend!)
  const mutableData = matStore.get(matMutable)!;
  mutableData.baseColor.r = 0.77;
  mutableData.baseColor.g = 0.33;
  mutableData.alphaMode = "blend";

  // Frame 2: must immediately pick up in-place mutation and route matMutable to fallback transparent drawMesh
  game.frame(1 / 60);
  const stats = { ...game.world.requireResource(RenderStats) };
  const counts = recorder.getCounts();
  const draws = canonicalize(recorder.draws);
  const bulkMetaLog = recorder.bulkMetaLog;

  game.destroy();
  if(!usePacked) {
    Object.assign(host!, { extractPackedMeshes: origExtract, sortPackedMeshes: origSort });
  }
  return { frame1Stats, frame1Counts, frame1Draws, stats, counts, draws, bulkMetaLog };
}

// 3. Test parity without temporal camera
const refA = runScene(false, false);
const packedA = runScene(true, false);

// Check frame 1 & frame 2 stats + canonical draws match (including stale/NULL handles & in-place mutation)
if(JSON.stringify(packedA.frame1Stats) !== JSON.stringify(refA.frame1Stats)) {
  throw new Error(`Frame 1 stats mismatch (no temporal):\nref=${JSON.stringify(refA.frame1Stats)}\npacked=${JSON.stringify(packedA.frame1Stats)}`);
}
if(JSON.stringify(packedA.frame1Draws) !== JSON.stringify(refA.frame1Draws)) {
  throw new Error(`Frame 1 draws mismatch (no temporal):\nref=${JSON.stringify(refA.frame1Draws)}\npacked=${JSON.stringify(packedA.frame1Draws)}`);
}
if(JSON.stringify(packedA.stats) !== JSON.stringify(refA.stats)) {
  throw new Error(`Stats mismatch (no temporal):\nref=${JSON.stringify(refA.stats)}\npacked=${JSON.stringify(packedA.stats)}`);
}
if(JSON.stringify(packedA.draws) !== JSON.stringify(refA.draws)) {
  throw new Error(`Draws mismatch (no temporal):\nref=${JSON.stringify(refA.draws)}\npacked=${JSON.stringify(packedA.draws)}`);
}
if(packedA.counts.drawMeshCalls <= packedA.frame1Counts.drawMeshCalls) {
  throw new Error(`Expected in-place alphaMode='blend' mutation to move draw to JS drawMesh: frame1=${packedA.frame1Counts.drawMeshCalls}, frame2=${packedA.counts.drawMeshCalls}`);
}
// Ordinary opaque meshes must use drawMeshes (1 call per camera) and NOT drawMesh!
if(packedA.counts.drawMeshesCalls !== 2) {
  throw new Error(`Expected 2 drawMeshes calls (one per cam), got ${packedA.counts.drawMeshesCalls}`);
}
if(packedA.counts.drawMeshCalls >= refA.counts.drawMeshCalls) {
  throw new Error(`Expected far fewer drawMesh calls on packed path: packed=${packedA.counts.drawMeshCalls}, ref=${refA.counts.drawMeshCalls}`);
}

// Verify sortPackedMeshes ordering: (doubleSided, meshId, matIdx, receiveShadows)
for(const entry of packedA.bulkMetaLog) {
  const m = entry.meta;
  const n = m.length / 3;
  for(let i = 1; i < n; i++) {
    const aDs = m[(i - 1) * 3 + 2]! & 1;
    const bDs = m[i * 3 + 2]! & 1;
    const aMesh = m[(i - 1) * 3]!;
    const bMesh = m[i * 3]!;
    const aMat = m[(i - 1) * 3 + 1]!;
    const bMat = m[i * 3 + 1]!;
    const aRs = m[(i - 1) * 3 + 2]! & 2;
    const bRs = m[i * 3 + 2]! & 2;
    const ok = aDs < bDs
      || (aDs === bDs && aMesh < bMesh)
      || (aDs === bDs && aMesh === bMesh && aMat < bMat)
      || (aDs === bDs && aMesh === bMesh && aMat === bMat && aRs <= bRs);
    if(!ok) {
      throw new Error(`Unsorted packed mesh meta at cam ${entry.cam} idx ${i}: ${JSON.stringify(m)}`);
    }
  }
}

// 4. Test parity WITH camera 1 having TemporalSampling (camera 0 stays on bulk path!)
const refB = runScene(false, true);
const packedB = runScene(true, true);

if(JSON.stringify(packedB.stats) !== JSON.stringify(refB.stats)) {
  throw new Error(`Stats mismatch (mixed temporal):\nref=${JSON.stringify(refB.stats)}\npacked=${JSON.stringify(packedB.stats)}`);
}
if(JSON.stringify(packedB.draws) !== JSON.stringify(refB.draws)) {
  throw new Error(`Draws mismatch (mixed temporal):\nref=${JSON.stringify(refB.draws)}\npacked=${JSON.stringify(packedB.draws)}`);
}
if(packedB.counts.drawMeshesCalls !== 1 || packedB.bulkMetaLog[0]?.cam !== 0) {
  throw new Error(`Expected ONLY camera 0 to use drawMeshes with temporal cam 1, got ${JSON.stringify({ counts: packedB.counts, cams: packedB.bulkMetaLog.map(e => e.cam) })}`);
}

// 5. Verify NativeGpuRenderBackend fallback when drawMeshes is absent & HeadlessRenderBackend packedOpaqueMeshes support
{
  const fallbackRec = makeRecorderGpu(false);
  const backend = new NativeGpuRenderBackend(fallbackRec.binding);
  const cube = createCubeMesh(1);
  backend.uploadMesh(1 as any, cube);
  const matFloats = new Float32Array(24);
  const matWords = new Uint32Array(matFloats.buffer);
  matFloats[0] = 0.5; matFloats[1] = 0.6; matFloats[2] = 0.7; matFloats[3] = 1;
  matFloats[8] = 0.4; matFloats[14] = 1; matFloats[15] = 1; matFloats[16] = 1; matFloats[17] = 1; matFloats[18] = -1;
  matWords[20] = 11; matWords[21] = 12; matWords[22] = 13; matWords[23] = 14;
  const matMeta = new Uint32Array([10, 1]);
  const meshFloats = new Float32Array(20);
  meshFloats[0] = 1; meshFloats[5] = 1; meshFloats[10] = 1; meshFloats[15] = 1;
  meshFloats[16] = 0.5; meshFloats[17] = 1; meshFloats[18] = 1; meshFloats[19] = 1;
  const meshMeta = new Uint32Array([1, 0, 3]); // doubleSided + receiveShadows
  const stats = { drawCalls: 0, triangles: 0, visibleMeshes: 0, visibleSprites: 0, gizmoSegments: 0 };
  const cam = {
    kind: "3d" as const,
    order: 0,
    viewMatrix: Mat4.identity(),
    projectionMatrix: Mat4.identity(),
    viewProjectionMatrix: Mat4.identity(),
    position: { x: 0, y: 0, z: 5 } as any,
    clearColor: Color.black()
  };
  backend.renderFrame({
    cameras: [cam],
    cameraPasses: [{
      camera: cam,
      opaqueMeshes: [],
      transparentMeshes: [],
      sprites: [],
      packedOpaqueMeshes: { count: 1, floats: meshFloats, meta: meshMeta, materialCount: 1, materialFloats: matFloats, materialMeta: matMeta }
    }],
    opaqueMeshes: [],
    transparentMeshes: [],
    sprites: [],
    packedVisibleMeshes: 1,
    directionalLights: [],
    pointLights: [],
    ambientColor: Color.black(),
    ambientBrightness: 0,
    gizmoVertices: new Float32Array(0),
    uiBatches: []
  }, stats);
  if(stats.drawCalls !== 1 || stats.triangles !== 12 || stats.visibleMeshes !== 1) {
    throw new Error(`Unexpected fallback stats: ${JSON.stringify(stats)}`);
  }
  const d = fallbackRec.draws[0]!;
  if(d.baseTexId !== 10 || d.drawFlags !== GPU_DRAW_FLAG_DOUBLE_SIDED || d.material[0] !== 0.25 || JSON.stringify(d.mapIds) !== "[11,12,13,14]") {
    throw new Error(`Unexpected fallback draw: ${JSON.stringify(d)}`);
  }

  const headless = new HeadlessRenderBackend();
  headless.uploadMesh(1 as any, cube);
  const hStats = { drawCalls: 0, triangles: 0, visibleMeshes: 0, visibleSprites: 0, gizmoSegments: 0 };
  headless.renderFrame({
    cameras: [cam],
    cameraPasses: [{
      camera: cam,
      opaqueMeshes: [],
      transparentMeshes: [],
      sprites: [],
      packedOpaqueMeshes: { count: 1, floats: meshFloats, meta: meshMeta, materialCount: 1, materialFloats: matFloats, materialMeta: matMeta }
    }],
    opaqueMeshes: [],
    transparentMeshes: [],
    sprites: [],
    packedVisibleMeshes: 1,
    directionalLights: [],
    pointLights: [],
    ambientColor: Color.black(),
    ambientBrightness: 0,
    gizmoVertices: new Float32Array(0),
    uiBatches: []
  }, hStats);
  if(hStats.drawCalls !== 1 || hStats.triangles !== 12 || hStats.visibleMeshes !== 1) {
    throw new Error(`Unexpected headless stats: ${JSON.stringify(hStats)}`);
  }
}

console.log(JSON.stringify({
  ok: true,
  noTemporalDraws: packedA.draws.length,
  noTemporalBulkCalls: packedA.counts.drawMeshesCalls,
  noTemporalDrawMeshCalls: packedA.counts.drawMeshCalls,
  noTemporalRefDrawMeshCalls: refA.counts.drawMeshCalls,
  mixedTemporalDraws: packedB.draws.length,
  mixedTemporalBulkCalls: packedB.counts.drawMeshesCalls
}));

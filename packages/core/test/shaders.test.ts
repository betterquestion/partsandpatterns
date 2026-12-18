import { expect, test } from "bun:test";
import { join } from "node:path";
import { createGame } from "../src/app/index.ts";
import { AssetFeature, Assets, AssetServer } from "../src/assets/index.ts";
import { compileGameShader, shaderLayout, shaderTarget } from "../src/cli/wgsl.ts";
import {
  Camera2D,
  ComputePass,
  createQuadMesh,
  CustomMaterial,
  Material,
  Mesh,
  Mesh3D,
  MeshMaterial,
  NativeGpuRenderBackend,
  RenderBackendResource,
  RenderFeature,
  RenderGraphResource,
  RenderStats,
  Shader,
  StorageBuffer,
  Texture,
  type ShaderData
} from "../src/render/index.ts";
import { TransformFeature } from "../src/transform/index.ts";

test("validates reflected descriptor sets, storage ordering and workgroup sizes", () => {
  const entryPoints = [{ workgroup_size: [8, 4, 2] }];
  const read = { set: 0, binding: 0, block_size: 64, readonly: true, type: "data" };
  const write = { ...read, readonly: false, set: 1, block_size: 128 };
  expect(shaderLayout("cs", { entryPoints, ssbos: [write, read] })).toEqual({
    inputs: [64],
    outputs: [128],
    textures: 0,
    uniformBytes: 0,
    threads: [8, 4, 2]
  });
  expect(() => shaderLayout("cs", { entryPoints, ssbos: [{ ...read, binding: 1 }] })).toThrow(/binding/);
  expect(() => shaderLayout("fs", { entryPoints, ssbos: [write] })).toThrow(/compute/);
  expect(() => shaderLayout("vs", { entryPoints })).toThrow(/matrices/);
  expect(() => shaderLayout("cs", { entryPoints: [{ workgroup_size: [32, 32, 2] }] })).toThrow(/workgroup/);
  expect(() => shaderLayout("cs", { entryPoints, ubos: [{ ...read, set: 2, block_size: 4097 }] })).toThrow(/4096/);
});

test("checks vertex material slots and rejects writes and oversized uniforms", () => {
  const matrix = { binding: 0, set: 1, type: "mat4", block_size: 64 };
  const material = { ...matrix, binding: 2, block_size: 16 };
  const input = { ...matrix, set: 0, readonly: true };
  const matrices = [matrix, { ...matrix, binding: 1 }];
  const layout = { entryPoints: [{}], ubos: [...matrices, material], ssbos: [input] };
  expect(shaderLayout("vs", layout).inputs).toEqual([64]);
  expect(shaderLayout("vs", layout).uniformBytes).toBe(16);
  expect(shaderLayout("vs", { ...layout, ubos: matrices }).uniformBytes).toBe(0);
  expect(() => shaderLayout("vs", { ...layout, ssbos: [matrix] })).toThrow(/compute/);
  expect(() => shaderLayout("vs", { ...layout, ssbos: [{ ...input, binding: 1 }] })).toThrow(/binding/);
  expect(() => shaderLayout("vs", { ...layout, ubos: [...matrices, { ...material, block_size: 4097 }] })).toThrow(/4096/);
});

test("keeps optional frame data separate from material uniforms", () => {
  const frame = { set: 3, binding: 0, type: "Frame", block_size: 32 };
  const frameWithJitter = { set: 3, binding: 0, type: "Frame", block_size: 48 };
  const material = { ...frame, block_size: 16 };
  expect(shaderLayout("fs", { entryPoints: [{}], ubos: [frame] }, true).uniformBytes).toBe(0);
  expect(shaderLayout("fs", { entryPoints: [{}], ubos: [frameWithJitter] }, true).uniformBytes).toBe(0);
  expect(shaderLayout("fs", { entryPoints: [{}], ubos: [material, { ...frame, binding: 1 }] }, true).uniformBytes).toBe(16);
  expect(shaderLayout("fs", { entryPoints: [{}], ubos: [material, { ...frameWithJitter, binding: 1 }] }, true).uniformBytes).toBe(16);
  expect(() => shaderLayout("fs", { entryPoints: [{}], ubos: [material] }, true)).toThrow(/32-byte or 48-byte/);
});

test("orders compute passes before draws, preserves uniform slices and releases shader assets", () => {
  const log: string[] = [];
  const backend = new NativeGpuRenderBackend({
    isAvailable: () => true,
    shaderFormat: () => "msl",
    uploadShader(info, code, vertex) {
      log.push("shader " + info[1] + " " + code[0] + " " + vertex.length);
      return true;
    },
    uploadStorage: () => true,
    deleteStorage(id) { log.push("delete buffer " + id); },
    deleteShader(id) { log.push("delete shader " + id); },
    dispatchCompute(words, bytes) {
      log.push("compute " + words[6] + " " + bytes.join(","));
      return true;
    },
    drawCustom(words) {
      log.push("material " + words[4] + " " + words[7] + " " + words[8] + " " + words[10]);
      return true;
    },
    uploadMesh: () => true,
    uploadTexture: () => true,
    beginFrame: () => true,
    drawMesh() { log.push("unexpected standard material"); },
    drawGizmoLines() {},
    endFrame() { log.push("present"); }
  });
  const game = createGame({ mode: "test" })
    .insertResource(RenderBackendResource, backend)
    .use(AssetFeature).use(TransformFeature).use(RenderFeature).start();
  const world = game.world;
  const assets = world.requireResource(AssetServer);
  const code = { spirv: [1], msl: [2], dxil: [3] };
  const desc = { code, threads: [8, 1, 1], uniformBytes: 4, textures: 0, inputs: [], outputs: [16] };
  const shader = assets.add(Shader, { ...desc, kind: "compute" });
  const fragment = assets.add(Shader, { ...desc, kind: "graphics", vertex: code, inputs: [16], textures: 1, outputs: [], uniformBytes: 0 });
  expect(() => CustomMaterial({ shader: fragment, blend: "alpha", motion: "rigid" })).toThrow(/opaque/);
  expect(() => CustomMaterial({ shader: fragment, depthWrite: false, motion: { shader: fragment } })).toThrow(/depth/);
  expect(() => CustomMaterial({ shader: fragment, instanceCount: 2, motion: "rigid" })).toThrow(/instances/);
  const a = assets.add(StorageBuffer, new Uint8Array(16));
  const b = assets.add(StorageBuffer, new Uint8Array(16));
  const texture = assets.add(Texture, { width: 1, height: 1, pixels: new Uint8Array(4) });
  const graph = world.requireResource(RenderGraphResource);
  const uniforms = new Uint8Array([99, 4, 3, 2, 1]).subarray(1);
  const pass = { shader, uniforms, name: "prepare", outputs: [a], groups: [3, 1, 1] as const };
  expect(() => ComputePass({ ...pass, inputs: [a] })).toThrow(/Duplicate/);
  expect(() => ComputePass({ ...pass, groups: [0, 1, 1] })).toThrow(/workgroup/);
  graph.addNode(ComputePass({ ...pass, name: "finish", after: ["prepare"], groups: [7, 1, 1], outputs: [b] }));
  graph.addNode(ComputePass(pass));
  world.spawn(Camera2D());
  const mesh = assets.add(Mesh, createQuadMesh());
  const material = assets.add(Material, CustomMaterial({
    shader: fragment,
    instanceCount: 12,
    inputs: [b],
    textures: [{ texture, sampler: "nearest" }],
    blend: "alpha",
    cull: "front",
    depthTest: false
  }));
  world.spawn(Mesh3D({ mesh }), MeshMaterial({ material }));
  const single = assets.add(Material, CustomMaterial({
    shader: fragment,
    inputs: [a],
    textures: [{ texture }],
    blend: "alpha"
  }));
  world.spawn(Mesh3D({ mesh }), MeshMaterial({ material: single }));
  for(const instanceCount of [0, -1, 1.2, NaN, 2 ** 32]) {
    expect(() => CustomMaterial({ shader: fragment, instanceCount })).toThrow(/instanceCount/);
  }
  game.frame(1 / 60);
  expect(world.requireResource(RenderStats).triangles).toBe(26);
  expect(log).toEqual([
    "shader 1 2 0",
    "shader 0 2 1",
    "compute 3 4,3,2,1",
    "compute 7 4,3,2,1",
    "material 1 13 12 " + b,
    "material 0 1 1 " + a,
    "present"
  ]);
  world.requireResource(Assets(Shader)).remove(fragment);
  world.requireResource(Assets(StorageBuffer)).remove(a);
  game.destroy();
  expect(log.slice(7).sort()).toEqual(["delete buffer " + a, "delete buffer " + b, "delete shader " + shader, "delete shader " + fragment].sort());
});

const hasTools = ["naga", "glslangValidator", "spirv-cross", "dxc"].every(tool => Bun.which(tool));
test.skipIf(!hasTools)("compiles shipped game fixtures and assigns distinct Metal buffer indices", () => {
  function compile(file: string): ShaderData {
    const source = compileGameShader(join(import.meta.dir, "fixtures/shaders/src", file));
    return JSON.parse(source.slice("export default ".length, -1));
  }
  const frame = compile("frame.wgsl");
  expect(frame.vertexFrame).toBe(true);
  expect(frame.fragmentFrame).toBe(true);
  expect(frame.uniformBytes).toBe(0);
  expect(frame.vertexUniformBytes).toBe(0);
  expect(Buffer.from(frame.vertex!.msl!).toString()).toContain("[[buffer(2)]]");
  expect(Buffer.from(frame.code.msl!).toString()).toContain("[[buffer(0)]]");
  const displaced = compile("vertex-resources.wgsl");
  expect(displaced.vertexUniformBytes).toBe(16);
  expect(displaced.vertexInputs).toEqual([0]);
  expect(displaced.uniformBytes).toBe(0);
  expect(displaced.inputs).toEqual([]);
  const vs = displaced.vertex!;
  expect(vs.spirv!.slice(0, 4)).toEqual([3, 2, 35, 7]);
  expect(vs.dxil!.slice(0, 4)).toEqual([68, 88, 66, 67]);
  const metal = Buffer.from(vs.msl!).toString();
  expect([...metal.matchAll(/\[\[buffer\((\d+)\)\]\]/g)].map(m => Number(m[1])).sort()).toEqual([0, 1, 2, 3]);
  const cs = compile("ridges.compute.wgsl");
  const fs = compile("sunset.wgsl");
  expect(cs.threads).toEqual([32, 1, 1]);
  expect(cs.kind).toBe("compute");
  expect(fs.textures).toBe(1);
  expect(fs.uniformBytes).toBe(16);
  expect(fs.vertex).toBeDefined();
  for(const stage of [cs.code, fs.code, fs.vertex!]) {
    expect(stage.spirv!.slice(0, 4)).toEqual([3, 2, 35, 7]);
    expect(stage.dxil!.slice(0, 4)).toEqual([68, 88, 66, 67]);
    const metal = Buffer.from(stage.msl!).toString();
    const indices = [...metal.matchAll(/\[\[buffer\((\d+)\)\]\]/g)].map(m => Number(m[1])).sort();
    expect(indices).toEqual(stage === cs.code ? [0, 1, 2] : [0, 1]);
  }
});

test("selects shader formats by platform, driver override, and build target", () => {
  expect(shaderTarget("run", "linux", "")).toBe("spirv");
  expect(shaderTarget("dev", "darwin", "")).toBe("msl");
  expect(shaderTarget("run", "win32", "")).toBe("dxil");
  expect(shaderTarget("dev", "win32", "Vulkan")).toBe("spirv");
  expect(shaderTarget("run", "linux", "direct3d12")).toBe("dxil");
  expect(shaderTarget("build", "linux", "")).toBe("spirv");
  expect(shaderTarget("build", "linux", "direct3d12")).toBe("spirv");
  expect(shaderTarget("build", "darwin", "")).toBe("msl");
  expect(shaderTarget("build", "win32", "")).toBe("dxil");
  expect(shaderTarget("build", "linux", "", "windows-x64")).toBe("dxil");
  expect(shaderTarget("build", "linux", "", "windows")).toBe("dxil");
  expect(shaderTarget("build", "linux", "", "macos-arm64")).toBe("msl");
  expect(shaderTarget("build", "win32", "", "linux-x64")).toBe("spirv");
  expect(shaderTarget("build", "linux", "", "all")).toBe("all");
  expect(() => shaderTarget("build", "linux", "", "bogus")).toThrow(/Unsupported shader build target/);
});

const hasVulkanTools = ["naga", "glslangValidator", "spirv-cross"].every(tool => Bun.which(tool));
test.skipIf(!hasVulkanTools)("emits only SPIR-V and preserves reflection for local Vulkan shaders", () => {
  for(const file of ["sunset.wgsl", "ridges.compute.wgsl"]) {
    const source = compileGameShader(join(import.meta.dir, "fixtures/shaders/src", file), "spirv");
    const shader: ShaderData = JSON.parse(source.slice("export default ".length, -1));
    expect(Object.keys(shader.code)).toEqual(["spirv"]);
    expect(shader.code.spirv!.slice(0, 4)).toEqual([3, 2, 35, 7]);
    expect(shader.uniformBytes).toBe(16);
    if(shader.kind === "graphics") expect(Object.keys(shader.vertex!)).toEqual(["spirv"]);
    else expect(shader.threads).toEqual([32, 1, 1]);
  }
});

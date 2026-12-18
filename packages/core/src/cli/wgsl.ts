import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cachedShader, ensureShaderTool, shaderFingerprint, shaderKey, shaderTool } from "./shader-cache.ts";
import type { Plugin } from "esbuild";

export type ShaderTarget = "spirv" | "msl" | "dxil" | "all";

export function shaderTarget(
  command: "dev" | "run" | "build",
  platform: NodeJS.Platform = process.platform,
  driver = process.env.SDL_GPU_DRIVER,
  target?: string
): ShaderTarget {
  if(command === "build") {
    if(target) {
      const normalized = target.toLowerCase();
      if(normalized === "all") return "all";
      if(normalized === "windows" || normalized === "win32" || normalized.startsWith("windows-")) return "dxil";
      if(normalized === "macos" || normalized === "darwin" || normalized.startsWith("macos-")) return "msl";
      if(normalized === "linux" || normalized.startsWith("linux-")) return "spirv";
      throw new Error("Unsupported shader build target: " + target);
    }
    if(platform === "darwin") return "msl";
    if(platform === "win32") return "dxil";
    return "spirv";
  }
  switch(driver?.toLowerCase()) {
    case "vulkan": return "spirv";
    case "metal": return "msl";
    case "direct3d12": return "dxil";
  }
  if(platform === "darwin") return "msl";
  if(platform === "win32") return "dxil";
  return "spirv";
}

type Stage = "vs" | "fs" | "cs";
type Binding = { name?: string, set: number, binding: number, block_size: number, readonly?: boolean, type: string };
interface Reflection {
  entryPoints: Array<{ workgroup_size?: number[] }>,
  ubos?: Binding[],
  ssbos?: Binding[],
  textures?: Binding[],
  images?: Binding[],
  separate_images?: Binding[],
  separate_samplers?: Binding[],
  inputs?: Array<{ location: number, type: string }>,
  outputs?: Array<{ location: number, type: string }>
}

function checkSlots(items: Binding[], set: number, start = 0) {
  items.sort((a, b) => a.binding - b.binding);
  if(items.length > 4 || items.some((item, i) => item.set !== set || item.binding !== start + i)) {
    throw new Error(`Expected up to four consecutive bindings from @group(${set}) @binding(${start})`);
  }
}

export function shaderLayout(stage: Stage, info: Reflection, frame = false) {
  const uniforms = info.ubos ?? [];
  const textures = info.textures ?? [];
  const reads = info.ssbos?.filter(b => b.readonly) ?? [];
  const writes = info.ssbos?.filter(b => !b.readonly) ?? [];
  if(info.images?.length || info.separate_images?.length || info.separate_samplers?.length ||
    textures.some(t => t.type !== "sampler2D")) throw new Error("Use sampled 2D textures and storage buffers");
  const compute = stage === "cs";
  const group = stage === "fs" ? 2 : 0;
  checkSlots(textures, group);
  checkSlots(reads, group, textures.length);
  checkSlots(writes, 1);
  checkSlots(uniforms, compute ? 2 : group + 1);
  if(!compute && writes.length) throw new Error("Only compute shaders can write storage buffers");
  if(stage === "vs") {
    if(textures.length || uniforms.length < 2 || uniforms[0]!.block_size !== 64 || uniforms[1]!.block_size !== 64) {
      throw new Error("Vertex stage expects view-projection and model matrices at group 1 bindings 0 and 1");
    }
    for(const input of info.inputs ?? []) {
      if(input.type !== ["vec3", "vec3", "vec2"][input.location]) throw new Error("Expected mesh position, normal or UV input");
    }
  }
  const user = stage === "vs" ? uniforms.slice(2) : uniforms;
  const frameSize = user.at(-1)?.block_size;
  if(frame && (compute || (frameSize !== 32 && frameSize !== 48))) {
    throw new Error("Frame globals require a 32-byte or 48-byte graphics uniform at group 3 binding 1");
  }
  const material = frame ? user.slice(0, -1) : user;
  if(material.length > 1 || (material[0]?.block_size ?? 0) > 4096) {
    throw new Error("Expected at most one uniform block of up to 4096 bytes");
  }
  const threads = info.entryPoints[0]?.workgroup_size ?? [1, 1, 1];
  if(threads.length !== 3 || threads[2]! > 64 || threads.some(n => !Number.isInteger(n) || n < 1) || threads.reduce((n, v) => n * v, 1) > 1024) throw new Error("Invalid workgroup size");
  return {
    textures: textures.length,
    inputs: reads.map(b => b.block_size),
    outputs: writes.map(b => b.block_size),
    uniformBytes: material[0]?.block_size ?? 0,
    threads
  };
}

function run(tool: string, ...args: string[]) {
  return execFileSync(shaderTool(tool), args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 });
}

function compile(path: string, dir: string, stage: Stage, target: ShaderTarget) {
  const entry = stage + "_main";
  const out = join(dir, entry);
  const spv = out + ".spv";
  const args = ["--entry-point", entry, "--keep-coordinate-space", "--compact"];
  // SDL uses per-stage uniform slots and combined texture/sampler descriptors.
  const glsl = out + ({ vs: ".vert", fs: ".frag", cs: ".comp" })[stage];
  run("naga", path, glsl, ...args, "--profile", "core450");
  const lines = readFileSync(glsl, "utf8").split("\n");
  const hasMaterial = lines.some(line => /\buniform\b/.test(line) &&
    (/_group_3_binding_0_(vs|fs)/.test(line) || /_group_1_binding_2_vs/.test(line)));
  let frame = false;
  const mapped = lines.map(line => {
    // Naga targets OpenGL. Vulkan includes the base instance in gl_InstanceIndex.
    if(stage === "vs") {
      if(line.trim() === "uniform uint naga_vs_first_instance;") return "";
      line = line.replace(/\bgl_InstanceID\b/g, "gl_InstanceIndex").replace(/\bnaga_vs_first_instance\b/g, "0u");
    }
    if(!/\b(uniform|buffer)\b/.test(line)) return line;
    const slot = /_group_(\d+)_binding_(\d+)_(vs|fs|cs)/.exec(line);
    if(!slot) throw new Error("Cannot map shader binding " + line);
    // SDL uniform slots are contiguous even when this stage omits material data.
    if(stage !== "cs" && slot[1] === "3" && slot[2] === "1" && /\buniform\b/.test(line)) {
      frame = true;
      const binding = (stage === "vs" ? 2 : 0) + Number(hasMaterial);
      return `layout(set=${stage === "vs" ? 1 : 3}, binding=${binding}) ${line}`;
    }
    // Let both stages reference the same WGSL material declaration.
    if(stage === "vs" && slot[1] === "3" && slot[2] === "0" && /\buniform\b/.test(line)) {
      return "layout(set=1, binding=2) " + line;
    }
    return `layout(set=${slot[1]}, binding=${slot[2]}) ${line}`;
  });
  writeFileSync(glsl, mapped.join("\n"));
  run("glslangValidator", "-V", glsl, "--source-entrypoint", "main", "-e", entry, "-o", spv);
  const info: Reflection = JSON.parse(run("spirv-cross", spv, "--reflect"));
  const layout = shaderLayout(stage, info, frame);
  const code: Partial<Record<Exclude<ShaderTarget, "all">, Buffer>> = {};
  if(target === "all" || target === "spirv") code.spirv = readFileSync(spv);
  if(target === "all" || target === "msl") {
    const metal = run("spirv-cross", spv, "--msl", "--msl-version", "20100", "--msl-decoration-binding");
    // Metal numbers uniforms and storage in a single buffer namespace.
    const msl = metal.replace(/((?:const )?device [^,\n]*?\[\[buffer\()(\d+)/g, (match, prefix: string, index: string) => {
      const slot = info.ssbos?.find(b => b.name && prefix.includes("device " + b.name + "&"));
      if(!slot) throw new Error("Cannot resolve Metal storage binding " + prefix);
      const offset = slot.readonly ? -layout.textures : layout.inputs.length;
      return prefix + (Number(index) + (info.ubos?.length ?? 0) + offset);
    });
    code.msl = Buffer.from(msl + "\0");
  }
  if(target === "all" || target === "dxil") {
    const hlsl = out + ".hlsl";
    run("spirv-cross", spv, "--hlsl", "--shader-model", "60", "--output", hlsl);
    const profile = stage === "fs" ? "ps" : stage;
    run("dxc", "-T", profile + "_6_0", "-E", "main", "-Fo", out + ".dxil", hlsl);
    code.dxil = readFileSync(out + ".dxil");
  }
  return { layout, code, frame };
}

function compileShaderData(path: string, target: ShaderTarget) {
  const dir = mkdtempSync(join(tmpdir(), "partsandpatterns-shader-"));
  try {
    const compute = path.endsWith(".compute.wgsl");
    const vertex = compute ? undefined : compile(path, dir, "vs", target);
    const stage = compile(path, dir, compute ? "cs" : "fs", target);
    if(vertex) {
      Object.assign(stage.layout, {
        vertexUniformBytes: vertex.layout.uniformBytes,
        vertexInputs: vertex.layout.inputs,
        vertexFrame: vertex.frame,
        fragmentFrame: stage.frame
      });
    }
    const data = { kind: compute ? "compute" : "graphics", ...stage.layout, vertex: vertex?.code, code: stage.code };
    return JSON.stringify(data, (_, value) => value?.type === "Buffer" ? value.data : value);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

export function compileGameShader(path: string, target: ShaderTarget = "all") {
  return "export default " + compileShaderData(path, target) + ";";
}

export function shaderPlugin(dev: boolean, target: ShaderTarget): Plugin {
  let fingerprint: string | undefined;
  let toolsReady: Promise<void> | undefined;
  const cache = new Map<string, { hash: string, contents: string }>();
  return {
    name: "partsandpatterns-wgsl",
    setup(build) {
      const directory = join(build.initialOptions.absWorkingDir ?? process.cwd(), ".cache/shaders");
      build.onLoad({ filter: /\.wgsl$/ }, async ({ path }) => {
        if(target === "dxil" || target === "all") {
          toolsReady ??= ensureShaderTool("dxc").then(() => undefined);
          try {
            await toolsReady;
          } catch (err) {
            toolsReady = undefined;
            throw err;
          }
        }
        if(target === "all") return { contents: compileGameShader(path, target), loader: "js" };
        fingerprint ??= shaderFingerprint(target);
        const hash = shaderKey(fingerprint, path.endsWith(".compute.wgsl"), readFileSync(path));
        let cached = cache.get(path);
        if(cached?.hash !== hash) {
          // A system-only hot swap would leave the previous shader assets in the live world.
          const key = JSON.stringify("shader:" + path);
          const json = cachedShader(directory, hash, () => compileShaderData(path, target));
          const contents = "export default " + json + ";" + (dev ? `
const registry = globalThis.__partsandpatternsDevRegistry;
const previous = registry.entries.get(${key});
if(previous && previous !== "${hash}") registry.needsFullReset = true;
registry.entries.set(${key}, "${hash}");` : "");
          cached = { hash, contents };
          cache.set(path, cached);
        }
        return { contents: cached.contents, loader: "js" };
      });
    }
  };
}

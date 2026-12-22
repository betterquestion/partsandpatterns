import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { writeIfChanged } from "./write-if-changed.ts";

const nativeDir = resolve(import.meta.dir, "..");
const shadersDir = join(nativeDir, "shaders");
const distShadersDir = join(nativeDir, "dist", "shaders");
const embedHeaderPath = join(nativeDir, "generated", "shaders_embed.h");

function findNaga(): string {
  const fromPath = Bun.which("naga");
  if(fromPath) return fromPath;
  const cargoBin = join(homedir(), ".cargo", "bin", process.platform === "win32" ? "naga.exe" : "naga");
  if(existsSync(cargoBin)) return cargoBin;
  throw new Error("naga CLI not found. Install it with: cargo install naga-cli --locked");
}

function run(...args: string[]) {
  const result = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe" });
  if(result.exitCode) throw new Error(`${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
}

function compileStage(name: string, stage: "vs" | "fs", entry = stage + "_main", symbol = "PP_" + name.toUpperCase() + "_" + stage.toUpperCase()) {
  const wgsl = join(shadersDir, name + ".wgsl");
  const prefix = join(distShadersDir, name + "." + entry);
  const spv = prefix + ".spv";
  const flags = ["--entry-point", entry, "--keep-coordinate-space", "--compact"];
  if(stage === "fs") {
    // SDL Vulkan uses combined image samplers. Naga's GLSL writer pairs
    // WGSL texture and sampler globals, retaining the texture binding in its name.
    const frag = prefix + ".frag";
    run(findNaga(), wgsl, frag, ...flags, "--profile", "core450");
    const source = readFileSync(frag, "utf8").split("\n").map(line => {
      if(!line.includes("uniform ")) return line;
      const binding = /_group_(\d+)_binding_(\d+)_fs/.exec(line);
      if(!binding) throw new Error("Unmapped shader resource: " + line);
      return `layout(set=${binding[1]}, binding=${binding[2]}) ${line}`;
    }).join("\n");
    writeFileSync(frag, source);
    run("glslangValidator", "-V", frag, "--source-entrypoint", "main", "-e", entry, "-o", spv);
  } else {
    run(findNaga(), wgsl, spv, ...flags);
  }

  const msl = prefix + ".metal";
  const hlsl = prefix + ".hlsl";
  const dxil = prefix + ".dxil";
  run("spirv-cross", spv, "--msl", "--msl-version", "20100", "--msl-decoration-binding", "--output", msl);
  run("spirv-cross", spv, "--hlsl", "--shader-model", "60", "--output", hlsl);
  run("dxc", "-T", stage === "vs" ? "vs_6_0" : "ps_6_0", "-E", "main", "-Fo", dxil, hlsl);
  // Metal shares buffer indices between vertex uniforms and storage.
  let metal = readFileSync(msl, "utf8");
  if(stage === "vs" && (name === "pbr" || name === "shadow" || name === "motion")) {
    metal = metal.replace(/((?:const )?device [^,\n]*?\[\[buffer\()(\d+)/g, (_, prefix: string, index: string) => prefix + (Number(index) + 1));
    writeFileSync(msl, metal);
  }
  if(!metal.includes(" " + entry + "(")) throw new Error("Missing Metal entry " + entry);
  headerParts.push(bytesToCArray(symbol + "_SPV", readFileSync(spv)));
  headerParts.push(bytesToCArray(symbol + "_MSL", Buffer.from(metal + "\0")));
  headerParts.push(bytesToCArray(symbol + "_DXIL", readFileSync(dxil)));
  headerParts.push(`static const ShaderVariants ${symbol} = {
  ${symbol}_SPV, sizeof(${symbol}_SPV), ${symbol}_MSL, sizeof(${symbol}_MSL), ${symbol}_DXIL, sizeof(${symbol}_DXIL), "${entry}"
};`);
}

// Naga's GLSL writer lacks f16 support. Use its SPIR-V writer and combine
// the sampler through SPIRV-Cross for SDL's Vulkan binding layout.
function compileHalfEasu() {
  const prefix = join(distShadersDir, "easu.fp16");
  const source = readFileSync(join(shadersDir, "easu.wgsl"), "utf8");
  const half = source.replace("alias TapFloat = f32;", "alias TapFloat = f16;");
  if(half === source) throw new Error("Missing EASU precision alias");
  writeFileSync(prefix + ".wgsl", "enable f16;\n" + half);
  run(findNaga(), prefix + ".wgsl", prefix + ".raw.spv", "--entry-point", "fs_main", "--keep-coordinate-space", "--compact");
  const frag = prefix + ".frag";
  run("spirv-cross", prefix + ".raw.spv", "--version", "450", "--output", frag);
  // textureDimensions and textureGather refer to the same image. Collapse
  // the dummy sampler emitted for the size query into the combined sampler.
  const glsl = readFileSync(frag, "utf8")
    .replace(/#if defined\(GL_AMD_gpu_shader_half_float\)[\s\S]*?#endif/, "#extension GL_EXT_shader_explicit_arithmetic_types_float16 : require")
    .replace(/^uniform sampler2D .*DummySampler;$/m, "")
    .replaceAll("SPIRV_Cross_CombinedSPIRV_Cross_DummySampler", "SPIRV_Cross_Combined")
    .replace("uniform sampler2D ", "layout(set=2, binding=0) uniform sampler2D ");
  if(!glsl.includes("layout(set=2, binding=0) uniform sampler2D ") || glsl.includes("DummySampler")) {
    throw new Error("Unexpected EASU sampler layout from SPIRV-Cross");
  }
  writeFileSync(frag, glsl);
  run("glslangValidator", "-V", frag, "--source-entrypoint", "main", "-e", "fs_main", "-o", prefix + ".spv");
  headerParts.push(bytesToCArray("PP_EASU_FP16_SPV", readFileSync(prefix + ".spv")).trimEnd());
}

function compileHalfRcas() {
  const prefix = join(distShadersDir, "rcas.fp16");
  const source = readFileSync(join(shadersDir, "rcas.wgsl"), "utf8");
  const half = source.replace("alias F = f32;", "alias F = f16;");
  if(half === source) throw new Error("Missing RCAS precision alias");
  writeFileSync(prefix + ".wgsl", "enable f16;\n" + half);
  run(findNaga(), prefix + ".wgsl", prefix + ".raw.spv", "--entry-point", "fs_main", "--keep-coordinate-space", "--compact");
  const frag = prefix + ".frag";
  run("spirv-cross", prefix + ".raw.spv", "--version", "450", "--output", frag);
  const glsl = readFileSync(frag, "utf8")
    .replace(/#if defined\(GL_AMD_gpu_shader_half_float\)[\s\S]*?#endif/, "#extension GL_EXT_shader_explicit_arithmetic_types_float16 : require")
    .replace("uniform sampler2D ", "layout(set=2, binding=0) uniform sampler2D ");
  if(!glsl.includes("layout(set=2, binding=0) uniform sampler2D ")) {
    throw new Error("Unexpected RCAS sampler layout from SPIRV-Cross");
  }
  writeFileSync(frag, glsl);
  run("glslangValidator", "-V", frag, "--source-entrypoint", "main", "-e", "fs_main", "-o", prefix + ".spv");
  headerParts.push(bytesToCArray("PP_RCAS_FP16_SPV", readFileSync(prefix + ".spv")).trimEnd());
}

function compileHalfTaa(entry: string, symbol: string) {
  const prefix = join(distShadersDir, `taa.${entry}.fp16`);
  const source = readFileSync(join(shadersDir, "taa.wgsl"), "utf8");
  const half = source.replace("alias F = f32;", "alias F = f16;");
  if(half === source) throw new Error("Missing TAA precision alias");
  writeFileSync(prefix + ".wgsl", "enable f16;\n" + half);
  run(findNaga(), prefix + ".wgsl", prefix + ".raw.spv", "--entry-point", entry, "--keep-coordinate-space", "-g");
  const frag = prefix + ".frag";
  run("spirv-cross", prefix + ".raw.spv", "--version", "450", "--output", frag);
  const bindings: Record<string, number> = { scene: 0, history: 1, velocity: 2, depth: 3, mask: 4 };
  let mapped = 0;
  let glsl = readFileSync(frag, "utf8")
    .replace(/#if defined\(GL_AMD_gpu_shader_half_float\)[\s\S]*?#endif/, "#extension GL_EXT_shader_explicit_arithmetic_types_float16 : require")
    .replace("layout(binding = 0, std140) uniform", "layout(set=3, binding=0, std140) uniform");
  if(glsl.includes("SPIRV_Cross_Combinedscenelinear_filter")) {
    glsl = glsl
      .replace(/^uniform sampler2D SPIRV_Cross_CombinedsceneSPIRV_Cross_DummySampler;\n/m, "")
      .replaceAll("SPIRV_Cross_CombinedsceneSPIRV_Cross_DummySampler", "SPIRV_Cross_Combinedscenelinear_filter");
  }
  glsl = glsl.split("\n").map(line => {
    const tex = /^uniform sampler2D SPIRV_Cross_Combined(scene|history|velocity|depth|mask)/.exec(line);
    if(tex) {
      mapped++;
      return `layout(set=2, binding=${bindings[tex[1]!]}) ${line}`;
    }
    return line;
  }).join("\n");
  if(mapped !== 5) throw new Error(`Expected 5 TAA samplers in ${entry}, mapped ${mapped}`);
  writeFileSync(frag, glsl);
  run("glslangValidator", "-V", frag, "--source-entrypoint", "main", "-e", entry, "-o", prefix + ".spv");
  headerParts.push(bytesToCArray(symbol, readFileSync(prefix + ".spv")).trimEnd());
}

function bytesToCArray(name: string, bytes: Uint8Array): string {
  const hex: string[] = [];
  for(let i = 0; i < bytes.length; i++) {
    hex.push(`0x${bytes[i]!.toString(16).padStart(2, "0")}`);
  }
  const rows: string[] = [];
  for(let i = 0; i < hex.length; i += 16) {
    rows.push(`  ${hex.slice(i, i + 16).join(", ")}`);
  }
  return [
    `static const uint8_t ${name}[${bytes.length}] = {`,
    rows.join(",\n"),
    "};",
    ""
  ].join("\n");
}

mkdirSync(distShadersDir, { recursive: true });
mkdirSync(join(nativeDir, "generated"), { recursive: true });

const targets = ["pbr", "sprite", "motion", "reactive", "taa", "inspect", "gizmo", "shadow", "ui", "post", "easu", "rcas"];
const sources = [import.meta.path, ...targets.map(name => join(shadersDir, name + ".wgsl"))];
const digest = new Bun.CryptoHasher("sha256");
for(const file of sources) digest.update(readFileSync(file));
const fingerprint = digest.digest("hex");

// Ordinary builds use the checked-in variants. An edit to the compiler or WGSL
// invalidates them together. Also detect truncated or hand-edited output.
if(existsSync(embedHeaderPath) && !process.argv.includes("--force")) {
  const header = readFileSync(embedHeaderPath, "utf8");
  const body = header.slice(header.indexOf("\n") + 1);
  if(header.startsWith(`/* ${fingerprint} ${Bun.SHA256.hash(body, "hex")} */\n`)) process.exit(0);
}

const headerParts = [
  "/* Generated from WGSL by scripts/compile-shaders.ts. */",
  "#pragma once",
  "#include <stddef.h>",
  "#include <stdint.h>",
  "typedef struct { const uint8_t *spv; size_t spv_len; const uint8_t *msl; size_t msl_len; const uint8_t *dxil; size_t dxil_len; const char *entry; } ShaderVariants;"
];
for(const name of targets) {
  if(name !== "taa" && name !== "inspect" && name !== "easu" && name !== "rcas" && name !== "reactive") compileStage(name, "vs");
  compileStage(name, "fs");
}
compileStage("sprite", "vs", "vs_hdr", "PP_SPRITE_HDR_VS");
compileStage("sprite", "fs", "fs_hdr", "PP_SPRITE_HDR_FS");
compileStage("taa", "fs", "fs_composite", "PP_TAA_COMPOSITE_FS");
compileStage("taa", "fs", "fs_upscale", "PP_TAAU_FS");
compileStage("taa", "fs", "fs_upscale_composite", "PP_TAAU_COMPOSITE_FS");
compileHalfEasu();
compileHalfRcas();
compileHalfTaa("fs_main", "PP_TAA_FP16_SPV");
compileHalfTaa("fs_composite", "PP_TAA_COMPOSITE_FP16_SPV");
compileHalfTaa("fs_upscale", "PP_TAAU_FP16_SPV");
compileHalfTaa("fs_upscale_composite", "PP_TAAU_COMPOSITE_FP16_SPV");
const body = headerParts.join("\n") + "\n";
writeIfChanged(embedHeaderPath, `/* ${fingerprint} ${Bun.SHA256.hash(body, "hex")} */\n` + body);

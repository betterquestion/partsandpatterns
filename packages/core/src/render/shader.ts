import { defineAssetType } from "../assets/index.ts";
import type { Handle } from "../ecs/index.ts";
import type { NativeHostGpuBinding } from "../platform/index.ts";
import type { RenderNode } from "./graph.ts";
import type { TextureData } from "./mesh.ts";

type Bytecode = Partial<Record<"spirv" | "msl" | "dxil", readonly number[]>>;

export interface ShaderData {
  readonly kind: "graphics" | "compute",
  readonly code: Bytecode,
  readonly vertex?: Bytecode,
  readonly vertexUniformBytes?: number,
  readonly vertexFrame?: boolean,
  readonly fragmentFrame?: boolean,
  readonly vertexInputs?: readonly number[],
  readonly uniformBytes: number,
  readonly threads: readonly number[],
  readonly textures: number,
  readonly inputs: readonly number[],
  readonly outputs: readonly number[]
}

export const Shader = defineAssetType<ShaderData>("Shader");
export const StorageBuffer = defineAssetType<Uint8Array>("StorageBuffer");

export interface ShaderBindings {
  readonly shader: Handle<ShaderData>,
  readonly uniforms?: Uint8Array | Float32Array | Uint32Array,
  readonly textures?: ReadonlyArray<{ texture: Handle<TextureData>, sampler?: "repeat" | "clamp" | "nearest" }>,
  readonly inputs?: ReadonlyArray<Handle<Uint8Array>>
}

export interface CustomMaterialOptions extends ShaderBindings {
  /** Opaque depth writers only. Companion shaders receive the temporal uniform block. */
  readonly motion?: "off" | "rigid" | Omit<ShaderBindings, "uniforms">,
  /** Include this surface in the reactive mask even with opaque blending. */
  readonly reactive?: boolean,
  readonly blend?: "opaque" | "alpha" | "additive",
  readonly cull?: "none" | "back" | "front",
  readonly depthTest?: boolean,
  readonly depthWrite?: boolean,
  /** One indexed draw. Use @builtin(instance_index) to address vertex storage. */
  readonly instanceCount?: number
}

export interface ComputePassOptions extends ShaderBindings {
  readonly name: string,
  readonly before?: readonly string[],
  readonly after?: readonly string[],
  readonly outputs: ReadonlyArray<Handle<Uint8Array>>,
  readonly groups: readonly [number, number, number]
}

export function ComputePass(options: ComputePassOptions): RenderNode {
  if(options.groups.length !== 3 || options.groups.some(v => !Number.isInteger(v) || v <= 0 || v > 65535)) throw new RangeError("Invalid compute workgroup count");
  const buffers = [...(options.inputs ?? []), ...options.outputs];
  if(new Set(buffers).size !== buffers.length) throw new Error("Duplicate compute buffer binding");
  return {
    name: options.name,
    before: options.before ?? (options.after?.includes("SubmitFrame") ? [] : ["SubmitFrame"]),
    after: options.after,
    run(_packet, backend) {
      backend.dispatchCompute?.(options);
    }
  };
}

const empty = new Uint8Array();

export function uploadShader(gpu: NativeHostGpuBinding, id: number, shader: ShaderData) {
  const format = gpu.shaderFormat?.();
  if(!format || !gpu.uploadShader) return false;
  const code = shader.code[format];
  const vertex = shader.vertex?.[format];
  if(!code || (shader.kind === "graphics" && !vertex)) {
    throw new Error(`Shader lacks ${format} code for the active GPU. Set SDL_GPU_DRIVER to match the runtime backend.`);
  }
  const vertexInputs = shader.vertexInputs ?? [];
  const frameStages = (shader.vertexFrame ? 1 : 0) | (shader.fragmentFrame ? 2 : 0);
  const extra = shader.vertexUniformBytes || vertexInputs.length || frameStages
    ? [shader.vertexUniformBytes ?? 0, vertexInputs.length, ...vertexInputs]
    : [];
  if(frameStages) extra.push(frameStages);
  const info = new Uint32Array([
    id,
    Number(shader.kind === "compute"),
    shader.textures,
    shader.inputs.length,
    shader.outputs.length,
    shader.uniformBytes,
    ...shader.threads,
    ...shader.inputs,
    ...shader.outputs,
    ...extra
  ]);
  return gpu.uploadShader(info, new Uint8Array(code), vertex ? new Uint8Array(vertex) : empty);
}

/** Shared draw and dispatch layout. Native code copies all data before returning. */
export function bindShader(gpu: NativeHostGpuBinding, binding: CustomMaterialOptions | ComputePassOptions, mesh = 0, model?: Float32Array, previous?: Float32Array, motionPass = false) {
  const textures = binding.textures ?? [];
  const inputs = binding.inputs ?? [];
  const compute = "groups" in binding;
  const outputs = compute ? binding.outputs : [];
  const slots = new Uint32Array(9 + textures.length + inputs.length + outputs.length);
  slots.set([binding.shader, textures.length, inputs.length, outputs.length]);
  if(compute) slots.set(binding.groups, 6);
  else {
    slots[8] = binding.instanceCount ?? 1;
    slots[6] = mesh;
    const blend = binding.blend === "alpha" || binding.blend === "additive";
    const additive = binding.blend === "additive" ? 32 : 0;
    const cull = binding.cull === "none" ? 2 : binding.cull === "front" ? 4 : 0;
    const depth = (binding.depthTest === false ? 8 : 0) | ((binding.depthWrite ?? !blend) ? 16 : 0);
    // Bits 6 and 7 are packet metadata, separate from the pipeline state.
    slots[7] = Number(blend) | additive | cull | depth | (motionPass ? 64 : 0) | (binding.reactive ? 128 : 0);
  }
  for(const [i, { texture, sampler }] of textures.entries()) {
    if(sampler === "nearest") slots[4] = slots[4]! | (1 << i);
    if(sampler === "clamp") slots[5] = slots[5]! | (1 << i);
    slots[9 + i] = texture;
  }
  slots.set(inputs, 9 + textures.length);
  slots.set(outputs, 9 + textures.length + inputs.length);
  const data = binding.uniforms;
  const bytes = data ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : empty;
  return model ? gpu.drawCustom?.(slots, bytes, model, previous) : gpu.dispatchCompute?.(slots, bytes);
}

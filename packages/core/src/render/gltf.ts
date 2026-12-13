import { defineAssetType, parseAssetPath, type AssetServer } from "../assets/index.ts";
import {
  Component,
  handle,
  managed,
  type ComponentInput,
  type Entity,
  type Handle,
  type Spawnable,
  type World
} from "../ecs/index.ts";
import { Color } from "../math/index.ts";
import { getNativeHostGlobal, type PlatformFilesystem } from "../platform/index.ts";
import { ChildOf, GlobalTransform, Transform, type TransformInstance } from "../transform/index.ts";
import { CastShadows, Mesh3D, MeshMaterial, ReceiveShadows, Visibility } from "./components.ts";
import { Material, StandardMaterial, type AlphaMode, type StandardMaterialData } from "./material.ts";
import { createMeshData, Mesh, Texture, type MeshData, type TextureData } from "./mesh.ts";

export interface NativeHostGltfParsedMesh {
  readonly positions: Float32Array,
  readonly normals: Float32Array,
  readonly uvs: Float32Array,
  readonly tangents?: Float32Array,
  readonly indices: Uint32Array,
  readonly materialIndex?: number
}

export interface NativeHostGltfMaterial {
  readonly name: string,
  readonly baseColorFactor: readonly [number, number, number, number],
  readonly emissiveFactor: readonly [number, number, number],
  readonly metallicFactor: number,
  readonly roughnessFactor: number,
  readonly alphaMode: AlphaMode,
  readonly alphaCutoff: number,
  readonly normalScale: number,
  readonly occlusionStrength: number,
  readonly doubleSided: boolean,
  readonly unlit: boolean,
  readonly baseColorImageIndex: number,
  readonly metallicRoughnessImageIndex: number,
  readonly normalImageIndex: number,
  readonly occlusionImageIndex: number,
  readonly emissiveImageIndex: number
}

export interface NativeHostGltfImage {
  readonly name: string,
  readonly uri: string | null,
  readonly mimeType: string | null,
  readonly bytes: Uint8Array | null
}

export interface NativeHostGltfNode {
  readonly name: string,
  readonly parentIndex: number,
  readonly meshIndex: number,
  readonly translation: readonly [number, number, number],
  readonly rotation: readonly [number, number, number, number],
  readonly scale: readonly [number, number, number],
  readonly children: readonly number[]
}

export interface NativeHostGltfSceneDef {
  readonly name: string,
  readonly rootNodes: readonly number[]
}

export interface NativeHostGltfParsedScene {
  readonly defaultSceneIndex: number,
  readonly meshes: ReadonlyArray<{
    readonly name: string,
    readonly primitives: readonly NativeHostGltfParsedMesh[]
  }>,
  readonly materials: readonly NativeHostGltfMaterial[],
  readonly images: readonly NativeHostGltfImage[],
  readonly nodes: readonly NativeHostGltfNode[],
  readonly scenes: readonly NativeHostGltfSceneDef[]
}

export interface NativeHostGltfBinding {
  parseMesh(
    data: Uint8Array,
    meshIndex?: number,
    primitiveIndex?: number,
    externalBuffers?: Record<string, Uint8Array>
  ): NativeHostGltfParsedMesh,
  parseScene(
    data: Uint8Array,
    externalBuffers?: Record<string, Uint8Array>
  ): NativeHostGltfParsedScene
}

export interface NativeHostImageBinding {
  decode(data: Uint8Array): TextureData
}

export interface GltfPrimitiveRef {
  readonly mesh: Handle<MeshData>,
  readonly material?: Handle<StandardMaterialData>
}

export interface GltfMeshEntry {
  readonly name: string,
  readonly primitives: readonly GltfPrimitiveRef[]
}

export interface GltfNodeEntry {
  readonly name: string,
  readonly parentIndex: number,
  readonly meshIndex: number,
  readonly translation: readonly [number, number, number],
  readonly rotation: readonly [number, number, number, number],
  readonly scale: readonly [number, number, number],
  readonly children: readonly number[]
}

export interface GltfSceneData {
  readonly name: string,
  readonly sceneIndex: number,
  readonly rootNodes: readonly number[],
  readonly nodes: readonly GltfNodeEntry[],
  readonly meshes: readonly GltfMeshEntry[],
  readonly materials: ReadonlyArray<Handle<StandardMaterialData>>,
  readonly textures: ReadonlyArray<Handle<TextureData>>
}

export const GltfScene = defineAssetType<GltfSceneData>("GltfScene");

export const GltfNodeName = Component.Struct("GltfNodeName", {
  name: managed<string>(() => "")
});

export const SceneRoot = Component.Struct(
  "SceneRoot",
  {
    scene: handle<GltfSceneData>()
  },
  {
    requires: [() => Transform(), () => GlobalTransform(), () => Visibility()]
  }
);

export interface SpawnGltfSceneOptions {
  readonly parent?: Entity,
  readonly transform?: TransformInstance | ComponentInput,
  readonly defaultMaterial?: Handle<StandardMaterialData>,
  readonly castShadows?: boolean,
  readonly receiveShadows?: boolean
}

export interface SpawnedGltfScene {
  readonly root: Entity,
  readonly entities: readonly Entity[],
  readonly nodesByIndex: ReadonlyMap<number, Entity>,
  readonly nodesByName: ReadonlyMap<string, Entity>
}

export type GltfEntitySpawner = Pick<World, "spawn">;

function getNativeGltfHost(): { gltf?: NativeHostGltfBinding, image?: NativeHostImageBinding } | undefined {
  return getNativeHostGlobal() as (ReturnType<typeof getNativeHostGlobal> & {
    gltf?: NativeHostGltfBinding,
    image?: NativeHostImageBinding
  }) | undefined;
}

function isGlbMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x67 &&
    bytes[1] === 0x6c &&
    bytes[2] === 0x54 &&
    bytes[3] === 0x46
  );
}

function decodeGltfUri(uri: string): string {
  try {
    return decodeURIComponent(uri);
  } catch {
    throw new Error(`Invalid percent-encoding in glTF URI "${uri}"`);
  }
}

export function resolveGltfRelativeUri(baseAssetPath: string, uri: string): string {
  if(!uri || uri.includes("\0")) {
    throw new Error(`Invalid glTF relative URI "${uri}"`);
  }
  if(
    uri.includes("://") ||
    uri.startsWith("/") ||
    uri.startsWith("\\") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(uri)
  ) {
    throw new Error(`Disallowed non-relative glTF URI "${uri}"`);
  }

  const decoded = decodeGltfUri(uri);
  if(
    decoded.includes("\0") ||
    decoded.startsWith("/") ||
    decoded.startsWith("\\") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded)
  ) {
    throw new Error(`Disallowed glTF URI "${uri}"`);
  }

  const normalizedBase = baseAssetPath.replaceAll("\\", "/");
  const slashIdx = normalizedBase.lastIndexOf("/");
  const baseParts = slashIdx >= 0 ? normalizedBase.slice(0, slashIdx).split("/").filter(Boolean) : [];
  const relParts = decoded.replaceAll("\\", "/").split("/");

  const out: string[] = [...baseParts];
  for(let i = 0; i < relParts.length; i++) {
    const part = relParts[i]!;
    if(part === "" || part === ".") continue;
    if(part === "..") {
      if(out.length === 0) {
        throw new Error(`glTF URI "${uri}" escapes asset root from "${baseAssetPath}"`);
      }
      out.pop();
    } else {
      out.push(part);
    }
  }

  if(out.length === 0) {
    throw new Error(`glTF URI "${uri}" resolved to an empty path`);
  }
  return out.join("/");
}

function decodeUtf8(bytes: Uint8Array): string {
  if(typeof TextDecoder !== "undefined") {
    return new TextDecoder().decode(bytes);
  }
  let out = "";
  let i = 0;
  while(i < bytes.length) {
    const b0 = bytes[i++]!;
    if(b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++]!;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      const b3 = bytes[i++]!;
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      const adj = cp - 0x10000;
      out += String.fromCharCode(0xd800 | (adj >> 10), 0xdc00 | (adj & 0x3ff));
    } else {
      out += "\ufffd";
    }
  }
  return out;
}

async function loadExternalGltfBuffers(
  filePath: string,
  bytes: Uint8Array,
  fs: PlatformFilesystem
): Promise<Record<string, Uint8Array> | undefined> {
  if(isGlbMagic(bytes)) {
    return undefined;
  }

  let doc: { buffers?: Array<{ uri?: unknown }> };
  try {
    const text = decodeUtf8(bytes);
    doc = JSON.parse(text) as { buffers?: Array<{ uri?: unknown }> };
  } catch {
    // Let cgltf report parse errors
    return undefined;
  }

  if(!Array.isArray(doc.buffers) || doc.buffers.length === 0) {
    return undefined;
  }

  const result: Record<string, Uint8Array> = {};
  let loadedCount = 0;

  for(let i = 0; i < doc.buffers.length; i++) {
    const entry = doc.buffers[i];
    if(!entry || typeof entry.uri !== "string" || entry.uri.length === 0) continue;
    if(entry.uri.startsWith("data:")) continue;

    const resolvedPath = resolveGltfRelativeUri(filePath, entry.uri);
    const decodedUri = decodeGltfUri(entry.uri);
    const bufBytes = await fs.readAssetBytes(resolvedPath);
    result[decodedUri] = bufBytes;
    if(entry.uri !== decodedUri) {
      result[entry.uri] = bufBytes;
    }
    loadedCount++;
  }

  return loadedCount > 0 ? result : undefined;
}

export function parseGltfMeshSubAsset(subAsset: string | undefined): {
  meshIndex: number,
  primitiveIndex: number | undefined
} {
  if(!subAsset) {
    return { meshIndex: 0, primitiveIndex: undefined };
  }
  const match = /^Mesh(\d+)(?:(?:\.|\/Primitive)(\d+))?$/i.exec(subAsset);
  if(!match) {
    return { meshIndex: 0, primitiveIndex: undefined };
  }
  const meshIndex = Number(match[1]);
  const primitiveIndex = match[2] !== undefined ? Number(match[2]) : undefined;
  return { meshIndex, primitiveIndex };
}

export function parseGltfSceneSubAsset(subAsset: string | undefined): number | undefined {
  if(!subAsset) return undefined;
  const match = /^Scene(\d+)$/i.exec(subAsset);
  if(!match) {
    throw new Error(`Invalid glTF scene sub-asset selector "#${subAsset}" (expected "#SceneN")`);
  }
  return Number(match[1]);
}

export async function loadGltfMeshAsset(path: string, fs: PlatformFilesystem): Promise<MeshData> {
  const { filePath, subAsset } = parseAssetPath(path);
  const { meshIndex, primitiveIndex } = parseGltfMeshSubAsset(subAsset);
  const bytes = await fs.readAssetBytes(filePath);
  const host = getNativeGltfHost();
  if(!host?.gltf) {
    throw new Error(`glTF/GLB mesh loading for "${path}" requires the native cgltf host`);
  }
  const externalBuffers = await loadExternalGltfBuffers(filePath, bytes, fs);
  const parsed = host.gltf.parseMesh(bytes, meshIndex, primitiveIndex, externalBuffers);
  return createMeshData(parsed.positions, parsed.normals, parsed.uvs, parsed.indices, parsed.tangents);
}

export async function loadGltfSceneAsset(
  path: string,
  fs: PlatformFilesystem,
  assets: AssetServer
): Promise<GltfSceneData> {
  const { filePath, subAsset } = parseAssetPath(path);
  const requestedSceneIndex = parseGltfSceneSubAsset(subAsset);
  const bytes = await fs.readAssetBytes(filePath);
  const host = getNativeGltfHost();
  if(!host?.gltf?.parseScene) {
    throw new Error(`glTF/GLB scene loading for "${path}" requires the native cgltf host`);
  }

  const externalBuffers = await loadExternalGltfBuffers(filePath, bytes, fs);
  const parsed = host.gltf.parseScene(bytes, externalBuffers);

  // 1. Decode and register embedded and external textures
  const textureHandles: Array<Handle<TextureData> | undefined> = [];
  const validTextureHandles: Array<Handle<TextureData>> = [];

  for(let i = 0; i < parsed.images.length; i++) {
    const img = parsed.images[i]!;
    let encodedBytes: Uint8Array | null = img.bytes;
    if(!encodedBytes && img.uri) {
      const resolvedTexPath = resolveGltfRelativeUri(filePath, img.uri);
      encodedBytes = await fs.readAssetBytes(resolvedTexPath);
    }
    if(encodedBytes && encodedBytes.length > 0) {
      if(!host.image) {
        throw new Error(`glTF texture decoding for "${path}" (image ${i}) requires the native SDL3_image host`);
      }
      const decoded = host.image.decode(encodedBytes);
      const texHandle = assets.add(Texture, decoded);
      textureHandles.push(texHandle);
      validTextureHandles.push(texHandle);
    } else {
      textureHandles.push(undefined);
    }
  }

  // 2. Register PBR materials
  const materialHandles: Array<Handle<StandardMaterialData>> = [];
  for(let i = 0; i < parsed.materials.length; i++) {
    const m = parsed.materials[i]!;
    const baseColorTexture = m.baseColorImageIndex >= 0 ? textureHandles[m.baseColorImageIndex] : undefined;
    const metallicRoughnessTexture = m.metallicRoughnessImageIndex >= 0 ? textureHandles[m.metallicRoughnessImageIndex] : undefined;
    const normalTexture = m.normalImageIndex >= 0 ? textureHandles[m.normalImageIndex] : undefined;
    const occlusionTexture = m.occlusionImageIndex >= 0 ? textureHandles[m.occlusionImageIndex] : undefined;
    const emissiveTexture = m.emissiveImageIndex >= 0 ? textureHandles[m.emissiveImageIndex] : undefined;

    const matData = StandardMaterial({
      baseColor: Color.linear(
        m.baseColorFactor[0],
        m.baseColorFactor[1],
        m.baseColorFactor[2],
        m.baseColorFactor[3]
      ),
      emissive: Color.linear(
        m.emissiveFactor[0],
        m.emissiveFactor[1],
        m.emissiveFactor[2],
        1
      ),
      metallic: m.metallicFactor,
      roughness: m.roughnessFactor,
      alphaMode: m.alphaMode,
      alphaCutoff: m.alphaCutoff,
      baseColorTexture,
      metallicRoughnessTexture,
      normalTexture,
      normalScale: m.normalScale,
      occlusionTexture,
      occlusionStrength: m.occlusionStrength,
      emissiveTexture,
      doubleSided: m.doubleSided,
      unlit: m.unlit
    });
    materialHandles.push(assets.add(Material, matData));
  }

  // 3. Register meshes (preserving every primitive and its material reference)
  const meshes: GltfMeshEntry[] = [];
  for(let m = 0; m < parsed.meshes.length; m++) {
    const srcMesh = parsed.meshes[m]!;
    const primitives: GltfPrimitiveRef[] = [];
    for(let p = 0; p < srcMesh.primitives.length; p++) {
      const srcPrim = srcMesh.primitives[p]!;
      const meshData = createMeshData(
        srcPrim.positions,
        srcPrim.normals,
        srcPrim.uvs,
        srcPrim.indices,
        srcPrim.tangents
      );
      const meshHandle = assets.add(Mesh, meshData);
      const matIdx = srcPrim.materialIndex ?? -1;
      const matHandle = matIdx >= 0 && matIdx < materialHandles.length ? materialHandles[matIdx] : undefined;
      primitives.push({
        mesh: meshHandle,
        ...(matHandle !== undefined ? { material: matHandle } : {})
      });
    }
    meshes.push({
      name: srcMesh.name,
      primitives
    });
  }

  // 4. Select scene and root nodes
  let sceneIndex = 0;
  let sceneName = "";
  let rootNodes: number[] = [];

  if(parsed.scenes.length > 0) {
    if(requestedSceneIndex !== undefined) {
      if(requestedSceneIndex < 0 || requestedSceneIndex >= parsed.scenes.length) {
        throw new Error(
          `Scene index ${requestedSceneIndex} out of range for "${path}" (scene count: ${parsed.scenes.length})`
        );
      }
      sceneIndex = requestedSceneIndex;
    } else {
      sceneIndex = parsed.defaultSceneIndex >= 0 && parsed.defaultSceneIndex < parsed.scenes.length
        ? parsed.defaultSceneIndex
        : 0;
    }
    const chosen = parsed.scenes[sceneIndex]!;
    sceneName = chosen.name;
    rootNodes = [...chosen.rootNodes];
  } else {
    if(requestedSceneIndex !== undefined && requestedSceneIndex !== 0) {
      throw new Error(`Scene index ${requestedSceneIndex} out of range for "${path}" (no scenes defined)`);
    }
    sceneIndex = 0;
    for(let i = 0; i < parsed.nodes.length; i++) {
      if(parsed.nodes[i]!.parentIndex < 0) {
        rootNodes.push(i);
      }
    }
  }

  const nodes: GltfNodeEntry[] = parsed.nodes.map(n => ({
    name: n.name,
    parentIndex: n.parentIndex,
    meshIndex: n.meshIndex,
    translation: [n.translation[0], n.translation[1], n.translation[2]],
    rotation: [n.rotation[0], n.rotation[1], n.rotation[2], n.rotation[3]],
    scale: [n.scale[0], n.scale[1], n.scale[2]],
    children: [...n.children]
  }));

  return {
    name: sceneName,
    sceneIndex,
    rootNodes,
    nodes,
    meshes,
    materials: materialHandles,
    textures: validTextureHandles
  };
}

export function spawnGltfSceneChildren(
  spawner: GltfEntitySpawner,
  parent: Entity,
  scene: GltfSceneData,
  options: Omit<SpawnGltfSceneOptions, "parent" | "transform"> = {}
): {
  readonly entities: readonly Entity[],
  readonly nodesByIndex: ReadonlyMap<number, Entity>,
  readonly nodesByName: ReadonlyMap<string, Entity>
} {
  const entities: Entity[] = [];
  const nodesByIndex = new Map<number, Entity>();
  const nodesByName = new Map<string, Entity>();
  const visited = new Set<number>();

  function spawnNode(nodeIndex: number, parentEntity: Entity): void {
    if(nodeIndex < 0 || nodeIndex >= scene.nodes.length || visited.has(nodeIndex)) {
      return;
    }
    visited.add(nodeIndex);

    const node = scene.nodes[nodeIndex]!;
    const meshEntry = node.meshIndex >= 0 && node.meshIndex < scene.meshes.length
      ? scene.meshes[node.meshIndex]
      : undefined;

    const components: Spawnable[] = [
      Transform({
        position: [node.translation[0], node.translation[1], node.translation[2]],
        rotation: {
          x: node.rotation[0],
          y: node.rotation[1],
          z: node.rotation[2],
          w: node.rotation[3]
        },
        scale: [node.scale[0], node.scale[1], node.scale[2]]
      }),
      GlobalTransform(),
      Visibility(),
      ChildOf(parentEntity)
    ];

    if(node.name.length > 0) {
      components.push(GltfNodeName({ name: node.name }));
    }

    // Single-primitive mesh attaches directly to the node entity; multi-primitive spawns ChildOf children
    if(meshEntry && meshEntry.primitives.length === 1) {
      const prim = meshEntry.primitives[0]!;
      components.push(Mesh3D({ mesh: prim.mesh }));
      const matHandle = prim.material ?? options.defaultMaterial;
      if(matHandle !== undefined) {
        components.push(MeshMaterial({ material: matHandle }));
      }
      if(options.castShadows) components.push(CastShadows);
      if(options.receiveShadows) components.push(ReceiveShadows);
    }

    const nodeEntity = spawner.spawn(...components);
    entities.push(nodeEntity);
    nodesByIndex.set(nodeIndex, nodeEntity);
    if(node.name.length > 0 && !nodesByName.has(node.name)) {
      nodesByName.set(node.name, nodeEntity);
    }

    if(meshEntry && meshEntry.primitives.length > 1) {
      for(let p = 0; p < meshEntry.primitives.length; p++) {
        const prim = meshEntry.primitives[p]!;
        const primComponents: Spawnable[] = [
          Transform(),
          GlobalTransform(),
          Visibility(),
          ChildOf(nodeEntity),
          Mesh3D({ mesh: prim.mesh })
        ];
        const matHandle = prim.material ?? options.defaultMaterial;
        if(matHandle !== undefined) {
          primComponents.push(MeshMaterial({ material: matHandle }));
        }
        if(options.castShadows) primComponents.push(CastShadows);
        if(options.receiveShadows) primComponents.push(ReceiveShadows);
        const primEntity = spawner.spawn(...primComponents);
        entities.push(primEntity);
      }
    }

    for(let c = 0; c < node.children.length; c++) {
      spawnNode(node.children[c]!, nodeEntity);
    }
  }

  for(let r = 0; r < scene.rootNodes.length; r++) {
    spawnNode(scene.rootNodes[r]!, parent);
  }

  return { entities, nodesByIndex, nodesByName };
}

export function spawnGltfScene(
  spawner: GltfEntitySpawner,
  scene: GltfSceneData,
  options: SpawnGltfSceneOptions = {}
): SpawnedGltfScene {
  const rootComponents: Spawnable[] = [
    options.transform ?? Transform(),
    GlobalTransform(),
    Visibility()
  ];
  if(scene.name.length > 0) {
    rootComponents.push(GltfNodeName({ name: scene.name }));
  }
  if(options.parent !== undefined) {
    rootComponents.push(ChildOf(options.parent));
  }
  const root = spawner.spawn(...rootComponents);
  const spawned = spawnGltfSceneChildren(spawner, root, scene, options);
  return {
    root,
    entities: [root, ...spawned.entities],
    nodesByIndex: spawned.nodesByIndex,
    nodesByName: spawned.nodesByName
  };
}

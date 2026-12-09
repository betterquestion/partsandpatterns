import {
  assertNativeHostBuilt,
  getNativeArtifactManifest,
  getNativeHostPath,
  isNativeHostBuilt,
  type NativeArtifactManifest
} from "@partsandpatterns/native";

export interface NativeHostArtifact {
  readonly path: string,
  readonly manifest: NativeArtifactManifest | null
}

export function resolveNativeHostArtifact(): NativeHostArtifact {
  const path = assertNativeHostBuilt();
  return {
    path,
    manifest: getNativeArtifactManifest()
  };
}

export {
  assertNativeHostBuilt,
  getNativeArtifactManifest,
  getNativeHostPath,
  isNativeHostBuilt,
  type NativeArtifactManifest
};

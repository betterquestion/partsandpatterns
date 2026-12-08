import { describe, expect, it } from "bun:test";
import { isNativeHostBuilt, resolveNativeHostArtifact } from "../src/platform/index.ts";

describe("monorepo foundation", () => {
  it("resolves and runs the built @sdl-ts/native host artifact", () => {
    expect(isNativeHostBuilt()).toBe(true);

    const artifact = resolveNativeHostArtifact();
    expect(artifact.manifest).not.toBeNull();
    expect(artifact.manifest?.name).toBe("sdl-ts-host");
    expect(artifact.manifest?.platform).toBe(process.platform);
    expect(artifact.manifest?.arch).toBe(process.arch);

    const proc = Bun.spawnSync([artifact.path, "--info"], {
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(proc.exitCode).toBe(0);
    const info = JSON.parse(proc.stdout.toString("utf8")) as {
      version: string;
      abiVersion: number;
    };
    expect(info.version).toBe("0.1.0");
    expect(info.abiVersion).toBe(1);
  });
});

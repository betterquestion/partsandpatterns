import { describe, expect, it } from "bun:test";
import { resolvePhysicsBuildType } from "./build-physics.ts";

describe("scripts/build-physics", () => {
  it("defaults to Release when BUILD_TYPE is unset or blank", () => {
    expect(resolvePhysicsBuildType(undefined)).toBe("Release");
    expect(resolvePhysicsBuildType("")).toBe("Release");
    expect(resolvePhysicsBuildType("   ")).toBe("Release");
  });

  it("respects an explicit BUILD_TYPE value", () => {
    expect(resolvePhysicsBuildType("Debug")).toBe("Debug");
    expect(resolvePhysicsBuildType(" RelWithDebInfo ")).toBe("RelWithDebInfo");
  });
});

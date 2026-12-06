import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readRenderResolutionPreference,
  resolveRenderResolution,
  writeRenderResolutionPreference,
} from "./render-resolution";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("render resolution preference", () => {
  it("resolves preferred values when declared and falls back safely otherwise", () => {
    expect(resolveRenderResolution(undefined, "720p")).toBeNull();
    expect(resolveRenderResolution([], "720p")).toBeNull();
    expect(resolveRenderResolution(["720p", "auto", "native"], null)).toBe("auto");
    expect(resolveRenderResolution(["720p", "auto", "native"], "native")).toBe("native");
    expect(resolveRenderResolution(["720p", "1080p"], "native")).toBe("720p");
  });

  it("persists per-core values and ignores invalid or unavailable storage", () => {
    expect(readRenderResolutionPreference("kirikiri2")).toBeNull();
    writeRenderResolutionPreference("kirikiri2", "720p");
    expect(readRenderResolutionPreference("kirikiri2")).toBe("720p");
    expect(readRenderResolutionPreference("other-core")).toBeNull();

    localStorage.setItem("retrom:render-resolution:kirikiri2", "4k");
    expect(readRenderResolutionPreference("kirikiri2")).toBeNull();

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(readRenderResolutionPreference("kirikiri2")).toBeNull();
    expect(() => writeRenderResolutionPreference("kirikiri2", "1080p")).not.toThrow();
  });
});

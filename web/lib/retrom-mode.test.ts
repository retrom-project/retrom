import { afterEach, describe, expect, it } from "vitest";
import { isReleaseMode } from "./retrom-mode";

describe("isReleaseMode", () => {
  const originalMode = process.env.RETROM_MODE;

  afterEach(() => {
    if (originalMode === undefined) {
      delete process.env.RETROM_MODE;
    } else {
      process.env.RETROM_MODE = originalMode;
    }
  });

  it("defaults to release mode when RETROM_MODE is unset or blank", () => {
    delete process.env.RETROM_MODE;
    expect(isReleaseMode()).toBe(true);
    expect(isReleaseMode(undefined)).toBe(true);
    expect(isReleaseMode("")).toBe(true);
    expect(isReleaseMode("   ")).toBe(true);
  });

  it("treats explicit release mode as release regardless of case or whitespace", () => {
    process.env.RETROM_MODE = "release";
    expect(isReleaseMode()).toBe(true);
    expect(isReleaseMode("RELEASE")).toBe(true);
    expect(isReleaseMode(" release ")).toBe(true);
  });

  it("treats non-release modes such as test or dev as non-release", () => {
    process.env.RETROM_MODE = "test";
    expect(isReleaseMode()).toBe(false);
    expect(isReleaseMode("dev")).toBe(false);
    expect(isReleaseMode("development")).toBe(false);
  });
});

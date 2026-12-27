import { afterEach, describe, expect, it, vi } from "vitest";
import { hapticTick } from "./haptics";

const originalMatchMedia = window.matchMedia;

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  });
});

describe("hapticTick", () => {
  it("triggers navigator.vibrate when reduced motion is not preferred", () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", {
      configurable: true,
      value: vibrate,
    });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({ matches: false })),
    });

    hapticTick(12);
    expect(vibrate).toHaveBeenCalledExactlyOnceWith(12);
  });

  it("skips vibration when prefers-reduced-motion is enabled", () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", {
      configurable: true,
      value: vibrate,
    });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({ matches: true })),
    });

    hapticTick(10);
    expect(vibrate).not.toHaveBeenCalled();
  });
});

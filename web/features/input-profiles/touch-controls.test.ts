import { describe, expect, it } from "vitest";
import {
  countCustomizedBindingActions,
  DEFAULT_TOUCH_GAMEPAD_ENABLED,
  DEFAULT_TOUCH_STICK_MODE,
  hasCustomizedBindings,
  hasTouchControlOverrides,
  resolveEffectiveTouchControls,
  resolveTouchWriteTarget,
} from "./touch-controls";
import type { UserInputProfile } from "./types";

function profile(overrides: Partial<UserInputProfile>): UserInputProfile {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    scope: "core",
    scopeKey: "fceumm",
    bindings: { ports: {} },
    extInfo: {},
    version: 1,
    createdAtMs: 1,
    updatedAtMs: 1,
    ...overrides,
  };
}

describe("resolveEffectiveTouchControls", () => {
  it("falls back to system defaults when no layer overrides touch preferences", () => {
    expect(resolveEffectiveTouchControls(null)).toEqual({
      gamepadEnabled: DEFAULT_TOUCH_GAMEPAD_ENABLED,
      gamepadEnabledSource: "default",
      stickMode: DEFAULT_TOUCH_STICK_MODE,
      stickModeSource: "default",
    });
  });

  it("merges global < core < game independently per field", () => {
    const resolved = resolveEffectiveTouchControls({
      global: profile({
        scope: "global",
        scopeKey: "default",
        extInfo: { touch: { gamepadEnabled: false, stickMode: "FIXED" } },
      }),
      core: profile({
        scope: "core",
        scopeKey: "kirikiri2",
        extInfo: { touch: { gamepadEnabled: true } },
      }),
      game: profile({
        scope: "game",
        scopeKey: "00000000-0000-0000-0000-000000000009",
        extInfo: { touch: { stickMode: "FLOATING" } },
      }),
    });
    expect(resolved).toEqual({
      gamepadEnabled: true,
      gamepadEnabledSource: "core",
      stickMode: "FLOATING",
      stickModeSource: "game",
    });
  });
});

describe("resolveTouchWriteTarget", () => {
  it("defaults to core scope and switches to game only when that field already has a game override", () => {
    expect(resolveTouchWriteTarget({}, "fceumm", "game-1", "gamepadEnabled")).toEqual({
      scope: "core",
      scopeKey: "fceumm",
    });
    const effective = {
      game: profile({
        scope: "game",
        scopeKey: "game-1",
        extInfo: { touch: { gamepadEnabled: false } },
      }),
    };
    expect(resolveTouchWriteTarget(effective, "fceumm", "game-1", "gamepadEnabled")).toEqual({
      scope: "game",
      scopeKey: "game-1",
    });
    expect(resolveTouchWriteTarget(effective, "fceumm", "game-1", "stickMode")).toEqual({
      scope: "core",
      scopeKey: "fceumm",
    });
  });
});

describe("profile classification helpers", () => {
  it("distinguishes touch-only profiles from keybinding profiles", () => {
    const touchOnly = profile({ extInfo: { touch: { gamepadEnabled: false } } });
    expect(hasTouchControlOverrides(touchOnly)).toBe(true);
    expect(hasCustomizedBindings(touchOnly)).toBe(false);
    expect(countCustomizedBindingActions(touchOnly)).toBe(0);

    const withBinding = profile({
      bindings: { ports: { "0": { keyboard: { south: ["KeyZ"] } } } },
    });
    expect(hasTouchControlOverrides(withBinding)).toBe(false);
    expect(hasCustomizedBindings(withBinding)).toBe(true);
    expect(countCustomizedBindingActions(withBinding)).toBe(1);
  });
});

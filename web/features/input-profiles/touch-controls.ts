import type {
  EffectiveInputProfiles,
  InputProfileScope,
  ResolvedTouchControls,
  TouchStickMode,
  UserInputProfile,
} from "./types";

export const DEFAULT_TOUCH_GAMEPAD_ENABLED = true;
export const DEFAULT_TOUCH_STICK_MODE: TouchStickMode = "FLOATING";

export function resolveEffectiveTouchControls(
  effective: EffectiveInputProfiles | null | undefined,
): ResolvedTouchControls {
  let gamepadEnabled = DEFAULT_TOUCH_GAMEPAD_ENABLED;
  let gamepadEnabledSource: ResolvedTouchControls["gamepadEnabledSource"] = "default";
  let stickMode: TouchStickMode = DEFAULT_TOUCH_STICK_MODE;
  let stickModeSource: ResolvedTouchControls["stickModeSource"] = "default";

  const layers: readonly [InputProfileScope, UserInputProfile | undefined][] = [
    ["global", effective?.global],
    ["core", effective?.core],
    ["game", effective?.game],
  ];
  for (const [source, profile] of layers) {
    const touch = profile?.extInfo?.touch;
    if (!touch) { continue; }
    if (typeof touch.gamepadEnabled === "boolean") {
      gamepadEnabled = touch.gamepadEnabled;
      gamepadEnabledSource = source;
    }
    if (touch.stickMode === "FLOATING" || touch.stickMode === "FIXED") {
      stickMode = touch.stickMode;
      stickModeSource = source;
    }
  }
  return { gamepadEnabled, gamepadEnabledSource, stickMode, stickModeSource };
}

export function countCustomizedBindingActions(profile: UserInputProfile): number {
  let total = 0;
  for (const port of Object.values(profile.bindings.ports ?? {})) {
    total += Object.keys(port.keyboard ?? {}).length + Object.keys(port.gamepad ?? {}).length;
  }
  return total;
}

export function hasCustomizedBindings(profile: UserInputProfile | null | undefined): boolean {
  return Boolean(profile && countCustomizedBindingActions(profile) > 0);
}

export function hasTouchControlOverrides(profile: UserInputProfile | null | undefined): boolean {
  const touch = profile?.extInfo?.touch;
  return Boolean(touch && (touch.gamepadEnabled !== undefined || touch.stickMode !== undefined));
}

export function resolveTouchWriteTarget(
  effective: EffectiveInputProfiles | null | undefined,
  coreId: string,
  gameId: string | undefined,
  field: "gamepadEnabled" | "stickMode",
): { scope: "core" | "game"; scopeKey: string } {
  if (gameId && effective?.game?.extInfo?.touch?.[field] !== undefined) {
    return { scope: "game", scopeKey: gameId };
  }
  return { scope: "core", scopeKey: coreId };
}

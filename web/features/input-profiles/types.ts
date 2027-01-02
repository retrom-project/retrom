import type { Schema } from "@/lib/api/types";
import type {
  RuntimeCanonicalActionV1,
  RuntimeGamepadSourceV1,
  RuntimeInputMappingV1,
  RuntimePortInputMappingV1,
  RuntimePortRoutingSnapshotV1,
  RuntimePortRoutingV1,
} from "@/features/player/runtime/contract";

export type {
  RuntimeCanonicalActionV1,
  RuntimeGamepadSourceV1,
  RuntimeInputMappingV1,
  RuntimePortInputMappingV1,
  RuntimePortRoutingSnapshotV1,
  RuntimePortRoutingV1,
};

export type InputProfileScope = Schema<"InputProfileScope">;
export type InputProfilePart = Schema<"InputProfilePart">;
export type UserInputProfile = Schema<"UserInputProfile">;
export type EffectiveInputProfiles = Schema<"EffectiveInputProfiles">;
export type InputProfileBindings = Schema<"InputProfileBindings">;
export type InputProfileExtInfo = Schema<"InputProfileExtInfo">;
export type TouchControlPreferences = Schema<"TouchControlPreferences">;
export type TouchStickMode = Schema<"TouchStickMode">;
export type PatchUserInputProfileExtInfoRequest = Schema<"PatchUserInputProfileExtInfoRequest">;
export type PortInputBindings = Schema<"PortInputBindings">;
export type GamepadSource = Schema<"GamepadSource">;
export type InputSchema = Schema<"InputSchema">;
export type InputSchemaVariant = Schema<"InputSchemaVariant">;
export type InputActionSpec = Schema<"InputActionSpec">;

export type PortIndex = 0 | 1 | 2 | 3;
export type BindingSource = "default" | "global" | "core" | "game";
export type TouchControlSource = BindingSource;
export type InputDeviceKind = "keyboard" | "gamepad";

export type ResolvedTouchControls = {
  gamepadEnabled: boolean;
  gamepadEnabledSource: TouchControlSource;
  stickMode: TouchStickMode;
  stickModeSource: TouchControlSource;
};

export type ResolvedPortBindings = {
  keyboard: Record<string, string[]>;
  keyboardSource: Record<string, BindingSource>;
  gamepad: Record<string, GamepadSource[]>;
  gamepadSource: Record<string, BindingSource>;
};

export type ResolvedInputBindings = {
  ports: Record<PortIndex, ResolvedPortBindings>;
};

export type BindingConflict = {
  device: InputDeviceKind;
  port: PortIndex;
  actionId: string;
  actionLabel: string;
  source: BindingSource;
};

export type ConflictCheckResult =
  | { kind: "reserved"; reason: string }
  | { kind: "conflicts"; conflicts: BindingConflict[] }
  | { kind: "none" };

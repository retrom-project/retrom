import type { Schema } from "@/lib/api/types";
import { resolveBindingVariant, type ControlGuideLookup } from "@/lib/control-guide";
import { formatGamepadSource, formatKeyCode, gamepadSourceKey } from "./key-labels";
import type {
  BindingConflict,
  BindingSource,
  ConflictCheckResult,
  EffectiveInputProfiles,
  GamepadSource,
  InputActionSpec,
  InputDeviceKind,
  InputProfileBindings,
  InputProfileScope,
  InputSchemaVariant,
  PortIndex,
  ResolvedInputBindings,
  ResolvedPortBindings,
  RuntimeCanonicalActionV1,
  RuntimeGamepadSourceV1,
  RuntimeInputMappingV1,
  RuntimePortInputMappingV1,
} from "./types";

export const ALL_PORTS: readonly PortIndex[] = [0, 1, 2, 3];

export const ACTION_GROUP_LABELS: Readonly<Record<InputActionSpec["group"], string>> = {
  direction: "方向控制",
  action: "动作按键",
  shoulder: "肩键 / 扳机",
  system: "系统键",
  analog: "摇杆方向",
};

export const GLOBAL_ACTIONS: readonly InputActionSpec[] = [
  { id: "dpad_up", label: "方向上", group: "direction" },
  { id: "dpad_down", label: "方向下", group: "direction" },
  { id: "dpad_left", label: "方向左", group: "direction" },
  { id: "dpad_right", label: "方向右", group: "direction" },
  { id: "south", label: "下方主键（A / ×）", group: "action" },
  { id: "east", label: "右侧键（B / ○）", group: "action" },
  { id: "west", label: "左侧键（X / □）", group: "action" },
  { id: "north", label: "上方键（Y / △）", group: "action" },
  { id: "l1", label: "左肩键（L1 / LB）", group: "shoulder" },
  { id: "r1", label: "右肩键（R1 / RB）", group: "shoulder" },
  { id: "l2", label: "左扳机（L2 / LT）", group: "shoulder" },
  { id: "r2", label: "右扳机（R2 / RT）", group: "shoulder" },
  { id: "l3", label: "左摇杆按下（L3）", group: "shoulder" },
  { id: "r3", label: "右摇杆按下（R3）", group: "shoulder" },
  { id: "select", label: "选择 / 投币（Select）", group: "system" },
  { id: "start", label: "开始 / 确认（Start）", group: "system" },
  { id: "lstick_up", label: "左摇杆上", group: "analog" },
  { id: "lstick_down", label: "左摇杆下", group: "analog" },
  { id: "lstick_left", label: "左摇杆左", group: "analog" },
  { id: "lstick_right", label: "左摇杆右", group: "analog" },
  { id: "rstick_up", label: "右摇杆上", group: "analog" },
  { id: "rstick_down", label: "右摇杆下", group: "analog" },
  { id: "rstick_left", label: "右摇杆左", group: "analog" },
  { id: "rstick_right", label: "右摇杆右", group: "analog" },
];

function defaultGlobalGamepadMap(): Record<string, GamepadSource[]> {
  return {
    south: [{ kind: "button", index: 0 }],
    east: [{ kind: "button", index: 1 }],
    west: [{ kind: "button", index: 2 }],
    north: [{ kind: "button", index: 3 }],
    l1: [{ kind: "button", index: 4 }],
    r1: [{ kind: "button", index: 5 }],
    l2: [{ kind: "button", index: 6 }],
    r2: [{ kind: "button", index: 7 }],
    select: [{ kind: "button", index: 8 }],
    start: [{ kind: "button", index: 9 }],
    l3: [{ kind: "button", index: 10 }],
    r3: [{ kind: "button", index: 11 }],
    dpad_up: [{ kind: "button", index: 12 }],
    dpad_down: [{ kind: "button", index: 13 }],
    dpad_left: [{ kind: "button", index: 14 }],
    dpad_right: [{ kind: "button", index: 15 }],
    lstick_left: [{ kind: "axis", index: 0, dir: -1 }],
    lstick_right: [{ kind: "axis", index: 0, dir: 1 }],
    lstick_up: [{ kind: "axis", index: 1, dir: -1 }],
    lstick_down: [{ kind: "axis", index: 1, dir: 1 }],
    rstick_left: [{ kind: "axis", index: 2, dir: -1 }],
    rstick_right: [{ kind: "axis", index: 2, dir: 1 }],
    rstick_up: [{ kind: "axis", index: 3, dir: -1 }],
    rstick_down: [{ kind: "axis", index: 3, dir: 1 }],
  };
}

export const GLOBAL_SCHEMA_VARIANT: InputSchemaVariant = {
  mode: "STANDARD_PAD",
  maxLocalPorts: 4,
  actions: [...GLOBAL_ACTIONS],
  defaults: {
    ports: {
      "0": {
        keyboard: {
          dpad_up: ["KeyW"], dpad_down: ["KeyS"], dpad_left: ["KeyA"], dpad_right: ["KeyD"],
          south: ["KeyK"], east: ["KeyJ"], west: ["KeyI"], north: ["KeyL"],
          select: ["Digit5"], start: ["Digit1"],
        },
        gamepad: defaultGlobalGamepadMap(),
      },
      "1": {
        keyboard: {
          dpad_up: ["ArrowUp"], dpad_down: ["ArrowDown"], dpad_left: ["ArrowLeft"], dpad_right: ["ArrowRight"],
          south: ["Numpad2"], east: ["Numpad1"], west: ["Numpad5"], north: ["Numpad3"],
          start: ["Digit2"],
        },
        gamepad: defaultGlobalGamepadMap(),
      },
      "2": { keyboard: {}, gamepad: defaultGlobalGamepadMap() },
      "3": { keyboard: {}, gamepad: defaultGlobalGamepadMap() },
    },
  },
};

export function resolveInputSchema(
  catalog: Schema<"RuntimeCatalog"> | null | undefined,
  lookup: ControlGuideLookup,
): InputSchemaVariant | null {
  return resolveBindingVariant(catalog, lookup, (item) => item.inputSchema);
}

function emptyPort(): ResolvedPortBindings {
  return { keyboard: {}, keyboardSource: {}, gamepad: {}, gamepadSource: {} };
}

function cloneSources(list: readonly GamepadSource[]): GamepadSource[] {
  return list.map((item) => ({ ...item }));
}

function applyLayer(
  target: ResolvedInputBindings,
  schema: InputSchemaVariant,
  layer: InputProfileBindings | undefined,
  source: BindingSource,
) {
  if (!layer?.ports) {
    return;
  }
  const actionIds = new Set(schema.actions.map((item) => item.id));
  for (const port of ALL_PORTS) {
    if (port >= schema.maxLocalPorts) { continue; }
    const portData = layer.ports[String(port)];
    if (!portData) { continue; }
    const dest = target.ports[port];
    if (portData.keyboard && schema.mode === "STANDARD_PAD") {
      for (const [action, codes] of Object.entries(portData.keyboard)) {
        if (!actionIds.has(action)) { continue; }
        dest.keyboard[action] = [...codes];
        dest.keyboardSource[action] = source;
      }
    }
    if (portData.gamepad) {
      for (const [action, sources] of Object.entries(portData.gamepad)) {
        if (!actionIds.has(action)) { continue; }
        dest.gamepad[action] = cloneSources(sources);
        dest.gamepadSource[action] = source;
      }
    }
  }
}

export function resolveEffectiveBindings(
  schema: InputSchemaVariant,
  effective: EffectiveInputProfiles | null | undefined,
  upToScope: InputProfileScope = "game",
): ResolvedInputBindings {
  const result: ResolvedInputBindings = {
    ports: { 0: emptyPort(), 1: emptyPort(), 2: emptyPort(), 3: emptyPort() },
  };
  for (const port of ALL_PORTS) {
    if (port >= schema.maxLocalPorts) { continue; }
    for (const action of schema.actions) {
      result.ports[port].keyboard[action.id] = [];
      result.ports[port].keyboardSource[action.id] = "default";
      result.ports[port].gamepad[action.id] = [];
      result.ports[port].gamepadSource[action.id] = "default";
    }
  }
  applyLayer(result, schema, schema.defaults, "default");
  if (effective?.global) {
    applyLayer(result, schema, effective.global.bindings, "global");
  }
  if (upToScope !== "global" && effective?.core) {
    applyLayer(result, schema, effective.core.bindings, "core");
  }
  if (upToScope === "game" && effective?.game) {
    applyLayer(result, schema, effective.game.bindings, "game");
  }
  return result;
}

export function resolveBaseBindingsForScope(
  schema: InputSchemaVariant,
  effective: EffectiveInputProfiles | null | undefined,
  scope: InputProfileScope,
): ResolvedInputBindings {
  if (scope === "global") {
    return resolveEffectiveBindings(schema, null, "global");
  }
  if (scope === "core") {
    return resolveEffectiveBindings(schema, { global: effective?.global }, "global");
  }
  return resolveEffectiveBindings(schema, { global: effective?.global, core: effective?.core }, "core");
}

export function cloneResolvedBindings(input: ResolvedInputBindings): ResolvedInputBindings {
  const ports = {} as Record<PortIndex, ResolvedPortBindings>;
  for (const port of ALL_PORTS) {
    const src = input.ports[port];
    const keyboard: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(src.keyboard)) { keyboard[k] = [...v]; }
    const gamepad: Record<string, GamepadSource[]> = {};
    for (const [k, v] of Object.entries(src.gamepad)) { gamepad[k] = cloneSources(v); }
    ports[port] = {
      keyboard,
      keyboardSource: { ...src.keyboardSource },
      gamepad,
      gamepadSource: { ...src.gamepadSource },
    };
  }
  return { ports };
}

function sameKeys(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((val, idx) => val === right[idx]);
}

function sameSources(a: readonly GamepadSource[] | undefined, b: readonly GamepadSource[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length &&
    left.every((val, idx) => gamepadSourceKey(val) === gamepadSourceKey(right[idx]!));
}

function buildSparseKeyboardMap(
  schema: InputSchemaVariant,
  base: ResolvedInputBindings,
  draft: ResolvedInputBindings,
  port: PortIndex,
  prevKeyboard: Record<string, string[]> | undefined,
  knownActions: ReadonlySet<string>,
): Record<string, string[]> {
  const keyboard: Record<string, string[]> = {};
  for (const [action, codes] of Object.entries(prevKeyboard ?? {})) {
    if (!knownActions.has(action) || schema.mode !== "STANDARD_PAD") {
      keyboard[action] = [...codes];
    }
  }
  if (schema.mode !== "STANDARD_PAD") { return keyboard; }
  for (const action of schema.actions) {
    const draftKeys = draft.ports[port].keyboard[action.id] ?? [];
    if (!sameKeys(draftKeys, base.ports[port].keyboard[action.id] ?? [])) {
      keyboard[action.id] = [...draftKeys];
    }
  }
  return keyboard;
}

function buildSparseGamepadMap(
  schema: InputSchemaVariant,
  base: ResolvedInputBindings,
  draft: ResolvedInputBindings,
  port: PortIndex,
  prevGamepad: Record<string, GamepadSource[]> | undefined,
  knownActions: ReadonlySet<string>,
): Record<string, GamepadSource[]> {
  const gamepad: Record<string, GamepadSource[]> = {};
  for (const [action, sources] of Object.entries(prevGamepad ?? {})) {
    if (!knownActions.has(action)) { gamepad[action] = cloneSources(sources); }
  }
  for (const action of schema.actions) {
    const draftPad = draft.ports[port].gamepad[action.id] ?? [];
    if (!sameSources(draftPad, base.ports[port].gamepad[action.id] ?? [])) {
      gamepad[action.id] = cloneSources(draftPad);
    }
  }
  return gamepad;
}

function buildSparsePortEntry(
  schema: InputSchemaVariant,
  base: ResolvedInputBindings,
  draft: ResolvedInputBindings,
  port: PortIndex,
  prevPort: InputProfileBindings["ports"][string] | undefined,
  knownActions: ReadonlySet<string>,
): InputProfileBindings["ports"][string] | null {
  const keyboard = buildSparseKeyboardMap(schema, base, draft, port, prevPort?.keyboard, knownActions);
  const gamepad = buildSparseGamepadMap(schema, base, draft, port, prevPort?.gamepad, knownActions);
  const hasKb = Object.keys(keyboard).length > 0;
  const hasGp = Object.keys(gamepad).length > 0;
  if (!hasKb && !hasGp) { return null; }
  return { ...(hasKb ? { keyboard } : {}), ...(hasGp ? { gamepad } : {}) };
}

export function buildSparseLayerBindings(
  schema: InputSchemaVariant,
  base: ResolvedInputBindings,
  draft: ResolvedInputBindings,
  existingLayer?: InputProfileBindings,
): InputProfileBindings {
  const knownActions = new Set(schema.actions.map((item) => item.id));
  const ports: InputProfileBindings["ports"] = {};
  for (const port of ALL_PORTS) {
    const portKey = String(port);
    const prevPort = existingLayer?.ports?.[portKey];
    if (port >= schema.maxLocalPorts) {
      if (prevPort) { ports[portKey] = prevPort; }
      continue;
    }
    const entry = buildSparsePortEntry(schema, base, draft, port, prevPort, knownActions);
    if (entry) { ports[portKey] = entry; }
  }
  return { ports };
}

export function toRuntimeInputMapping(
  resolved: ResolvedInputBindings,
  schema: InputSchemaVariant,
): RuntimeInputMappingV1 {
  const ports: RuntimeInputMappingV1["ports"] = {};
  for (const port of ALL_PORTS) {
    if (port >= schema.maxLocalPorts) { continue; }
    const entry = resolved.ports[port];
    const portMapping: RuntimePortInputMappingV1 = {};
    if (schema.mode === "STANDARD_PAD") {
      const keyboard: NonNullable<RuntimePortInputMappingV1["keyboard"]> = {};
      for (const action of schema.actions) {
        keyboard[action.id as RuntimeCanonicalActionV1] = [...(entry.keyboard[action.id] ?? [])];
      }
      portMapping.keyboard = keyboard;
    }
    const gamepad: NonNullable<RuntimePortInputMappingV1["gamepad"]> = {};
    for (const action of schema.actions) {
      const list = entry.gamepad[action.id] ?? [];
      gamepad[action.id as RuntimeCanonicalActionV1] = list.map((src): RuntimeGamepadSourceV1 =>
        src.kind === "button"
          ? { kind: "button", index: src.index }
          : { kind: "axis", index: Math.max(0, Math.min(3, Math.trunc(src.index))) as 0 | 1 | 2 | 3, dir: (src.dir === -1 ? -1 : 1) },
      );
    }
    portMapping.gamepad = gamepad;
    ports[port] = portMapping;
  }
  return { ports };
}

function detectKeyboardConflicts(
  schema: InputSchemaVariant,
  draft: ResolvedInputBindings,
  targetPort: PortIndex,
  targetActionId: string,
  code: string,
  limit: number,
  actionLabels: ReadonlyMap<string, string>,
): BindingConflict[] {
  const conflicts: BindingConflict[] = [];
  for (const port of ALL_PORTS) {
    if (port >= limit) { continue; }
    for (const action of schema.actions) {
      if (port === targetPort && action.id === targetActionId) { continue; }
      if ((draft.ports[port].keyboard[action.id] ?? []).includes(code)) {
        conflicts.push({
          device: "keyboard",
          port,
          actionId: action.id,
          actionLabel: actionLabels.get(action.id) ?? action.id,
          source: draft.ports[port].keyboardSource[action.id] ?? "default",
        });
      }
    }
  }
  return conflicts;
}

function detectGamepadConflicts(
  schema: InputSchemaVariant,
  draft: ResolvedInputBindings,
  targetPort: PortIndex,
  targetActionId: string,
  sourceKey: string,
  actionLabels: ReadonlyMap<string, string>,
): BindingConflict[] {
  const conflicts: BindingConflict[] = [];
  for (const action of schema.actions) {
    if (action.id === targetActionId) { continue; }
    const sources = draft.ports[targetPort].gamepad[action.id] ?? [];
    if (sources.some((item) => gamepadSourceKey(item) === sourceKey)) {
      conflicts.push({
        device: "gamepad",
        port: targetPort,
        actionId: action.id,
        actionLabel: actionLabels.get(action.id) ?? action.id,
        source: draft.ports[targetPort].gamepadSource[action.id] ?? "default",
      });
    }
  }
  return conflicts;
}

export function detectBindingConflicts(
  schema: InputSchemaVariant,
  draft: ResolvedInputBindings,
  device: InputDeviceKind,
  targetPort: PortIndex,
  targetActionId: string,
  candidate: string | GamepadSource,
  maxPortsOverride?: number,
): ConflictCheckResult {
  if (device === "keyboard" && candidate === "Escape") {
    return { kind: "reserved", reason: "Esc 为播放器系统菜单快捷键，不可用于游戏按键绑定。" };
  }
  const actionLabels = new Map(schema.actions.map((item) => [item.id, item.label]));
  const limit = Math.min(schema.maxLocalPorts, maxPortsOverride ?? schema.maxLocalPorts);
  const conflicts = device === "keyboard"
    ? detectKeyboardConflicts(schema, draft, targetPort, targetActionId, candidate as string, limit, actionLabels)
    : detectGamepadConflicts(schema, draft, targetPort, targetActionId, gamepadSourceKey(candidate as GamepadSource), actionLabels);
  return conflicts.length > 0 ? { kind: "conflicts", conflicts } : { kind: "none" };
}

export function applyResolvedBindingsToGuide(
  guide: Schema<"ControlGuideVariant"> | null,
  schema: InputSchemaVariant | null,
  resolved: ResolvedInputBindings | null,
): Schema<"ControlGuideVariant"> | null {
  if (!guide || !schema || !resolved) {
    return guide;
  }
  const buildGroups = (port: PortIndex, device: InputDeviceKind): Schema<"ControlGroup">[] => {
    const byGroup = new Map<InputActionSpec["group"], Schema<"ControlBindingEntry">[]>();
    for (const action of schema.actions) {
      const keys = device === "keyboard"
        ? (resolved.ports[port].keyboard[action.id] ?? []).map(formatKeyCode)
        : (resolved.ports[port].gamepad[action.id] ?? []).map(formatGamepadSource);
      if (!keys.length) { continue; }
      const list = byGroup.get(action.group) ?? [];
      list.push({ action: action.label, keys, ...(action.note ? { note: action.note } : {}) });
      byGroup.set(action.group, list);
    }
    const groups: Schema<"ControlGroup">[] = [];
    for (const [groupKey, bindings] of byGroup) {
      const prefix = port > 0 ? `${port + 1}P · ` : "";
      groups.push({ title: `${prefix}${ACTION_GROUP_LABELS[groupKey]}`, bindings });
    }
    return groups;
  };

  const schemes = guide.schemes.map((scheme): Schema<"ControlScheme"> => {
    if (scheme.device === "keyboard" && schema.mode === "STANDARD_PAD") {
      const groups: Schema<"ControlGroup">[] = [];
      for (const port of ALL_PORTS) {
        if (port >= schema.maxLocalPorts) { continue; }
        groups.push(...buildGroups(port, "keyboard"));
      }
      return groups.length > 0 ? { ...scheme, groups } : scheme;
    }
    if (scheme.device === "gamepad") {
      const groups = buildGroups(0, "gamepad");
      return groups.length > 0 ? { ...scheme, groups } : scheme;
    }
    return scheme;
  });

  return { ...guide, schemes };
}

export function isDraftDirty(
  schema: InputSchemaVariant,
  initial: ResolvedInputBindings,
  draft: ResolvedInputBindings,
): boolean {
  for (const port of ALL_PORTS) {
    if (port >= schema.maxLocalPorts) { continue; }
    for (const action of schema.actions) {
      if (schema.mode === "STANDARD_PAD" &&
        !sameKeys(initial.ports[port].keyboard[action.id], draft.ports[port].keyboard[action.id])) {
        return true;
      }
      if (!sameSources(initial.ports[port].gamepad[action.id], draft.ports[port].gamepad[action.id])) {
        return true;
      }
    }
  }
  return false;
}

export function isPortDirty(
  schema: InputSchemaVariant,
  initial: ResolvedInputBindings,
  draft: ResolvedInputBindings,
  port: PortIndex,
): boolean {
  for (const action of schema.actions) {
    if (schema.mode === "STANDARD_PAD" &&
      !sameKeys(initial.ports[port].keyboard[action.id], draft.ports[port].keyboard[action.id])) {
      return true;
    }
    if (!sameSources(initial.ports[port].gamepad[action.id], draft.ports[port].gamepad[action.id])) {
      return true;
    }
  }
  return false;
}

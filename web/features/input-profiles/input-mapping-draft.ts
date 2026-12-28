import { gamepadSourceKey } from "./key-labels";
import { cloneResolvedBindings } from "./merge";
import type { ActionCaptureTarget } from "./input-mapping-action-list";
import type {
  BindingConflict,
  GamepadSource,
  InputActionSpec,
  InputDeviceKind,
  InputProfileScope,
  InputSchemaVariant,
  PortIndex,
  ResolvedInputBindings,
} from "./types";

const MAX_KEYS_PER_ACTION = 4;
const MAX_GAMEPAD_SOURCES = 2;

export function applyBindingCommit(
  prev: ResolvedInputBindings,
  scope: InputProfileScope,
  target: ActionCaptureTarget,
  candidate: string | GamepadSource,
  clearConflicts: readonly BindingConflict[],
): ResolvedInputBindings {
  const next = cloneResolvedBindings(prev);
  for (const conflict of clearConflicts) {
    if (conflict.device === "keyboard") {
      const code = candidate as string;
      next.ports[conflict.port].keyboard[conflict.actionId] =
        (next.ports[conflict.port].keyboard[conflict.actionId] ?? []).filter((item) => item !== code);
      next.ports[conflict.port].keyboardSource[conflict.actionId] = scope;
    } else {
      const key = gamepadSourceKey(candidate as GamepadSource);
      next.ports[conflict.port].gamepad[conflict.actionId] =
        (next.ports[conflict.port].gamepad[conflict.actionId] ?? []).filter(
          (item) => gamepadSourceKey(item) !== key,
        );
      next.ports[conflict.port].gamepadSource[conflict.actionId] = scope;
    }
  }
  if (target.device === "keyboard") {
    const code = candidate as string;
    const cur = next.ports[target.port].keyboard[target.actionId] ?? [];
    if (!cur.includes(code)) {
      next.ports[target.port].keyboard[target.actionId] = [...cur, code].slice(0, MAX_KEYS_PER_ACTION);
    }
    next.ports[target.port].keyboardSource[target.actionId] = scope;
  } else {
    const src = candidate as GamepadSource;
    const cur = next.ports[target.port].gamepad[target.actionId] ?? [];
    if (!cur.some((item) => gamepadSourceKey(item) === gamepadSourceKey(src))) {
      next.ports[target.port].gamepad[target.actionId] = [...cur, src].slice(0, MAX_GAMEPAD_SOURCES);
    }
    next.ports[target.port].gamepadSource[target.actionId] = scope;
  }
  return next;
}

export function removeActionBinding(
  prev: ResolvedInputBindings,
  scope: InputProfileScope,
  port: PortIndex,
  actionId: string,
  kind: InputDeviceKind,
  index: number,
): ResolvedInputBindings {
  const next = cloneResolvedBindings(prev);
  if (kind === "keyboard") {
    next.ports[port].keyboard[actionId] = (next.ports[port].keyboard[actionId] ?? []).filter((_, i) => i !== index);
    next.ports[port].keyboardSource[actionId] = scope;
  } else {
    next.ports[port].gamepad[actionId] = (next.ports[port].gamepad[actionId] ?? []).filter((_, i) => i !== index);
    next.ports[port].gamepadSource[actionId] = scope;
  }
  return next;
}

export function revertActionBinding(
  prev: ResolvedInputBindings,
  base: ResolvedInputBindings,
  port: PortIndex,
  actionId: string,
  kind: InputDeviceKind,
): ResolvedInputBindings {
  const next = cloneResolvedBindings(prev);
  if (kind === "keyboard") {
    next.ports[port].keyboard[actionId] = [...(base.ports[port].keyboard[actionId] ?? [])];
    next.ports[port].keyboardSource[actionId] = base.ports[port].keyboardSource[actionId] ?? "default";
  } else {
    next.ports[port].gamepad[actionId] = (base.ports[port].gamepad[actionId] ?? []).map((s) => ({ ...s }));
    next.ports[port].gamepadSource[actionId] = base.ports[port].gamepadSource[actionId] ?? "default";
  }
  return next;
}

export function copyP1GamepadBindings(
  prev: ResolvedInputBindings,
  schema: InputSchemaVariant,
  scope: InputProfileScope,
  activePort: PortIndex,
): ResolvedInputBindings {
  const next = cloneResolvedBindings(prev);
  for (const action of schema.actions) {
    next.ports[activePort].gamepad[action.id] = (prev.ports[0].gamepad[action.id] ?? []).map((s) => ({ ...s }));
    next.ports[activePort].gamepadSource[action.id] = scope;
  }
  return next;
}

export function groupSchemaActions(actions: readonly InputActionSpec[]) {
  const map = new Map<InputActionSpec["group"], InputActionSpec[]>();
  for (const action of actions) {
    const list = map.get(action.group) ?? [];
    list.push(action);
    map.set(action.group, list);
  }
  return [...map.entries()];
}

export function resolveScopeKey(scope: InputProfileScope, coreId?: string, gameId?: string): string {
  if (scope === "global") { return "default"; }
  return scope === "core" ? (coreId ?? "") : (gameId ?? "");
}

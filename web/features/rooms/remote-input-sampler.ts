import type {
  RuntimeCanonicalActionV1,
  RuntimeGamepadSourceV1,
  RuntimePortInputMappingV1,
  RuntimeStandardGamepadStateV1,
} from "@/features/player/runtime/contract";
import {
  encodeRemoteInputPacket,
  INPUT_MSG_GAMEPAD,
  INPUT_MSG_RELEASE,
} from "./protocol";

const SAMPLE_INTERVAL_MS = 8; // 125Hz polling for low input latency
const KEEPALIVE_INTERVAL_MS = 100;
const AXIS_EPSILON = 0.02;
const BUTTON_PRESS_THRESHOLD = 0.5;
const AXIS_DIGITAL_THRESHOLD = 0.5;

const ACTION_TO_BUTTON: Readonly<Partial<Record<RuntimeCanonicalActionV1, number>>> = {
  south: 0, east: 1, west: 2, north: 3,
  l1: 4, r1: 5, l2: 6, r2: 7,
  select: 8, start: 9, l3: 10, r3: 11,
  dpad_up: 12, dpad_down: 13, dpad_left: 14, dpad_right: 15,
};

const ACTION_TO_AXIS: Readonly<
  Partial<Record<RuntimeCanonicalActionV1, { readonly axis: 0 | 1 | 2 | 3; readonly dir: -1 | 1 }>>
> = {
  lstick_left: { axis: 0, dir: -1 },
  lstick_right: { axis: 0, dir: 1 },
  lstick_up: { axis: 1, dir: -1 },
  lstick_down: { axis: 1, dir: 1 },
  rstick_left: { axis: 2, dir: -1 },
  rstick_right: { axis: 2, dir: 1 },
  rstick_up: { axis: 3, dir: -1 },
  rstick_down: { axis: 3, dir: 1 },
};

/**
 * Default desktop keyboard -> W3C Standard Gamepad button bit index mapping.
 * Core-specific overrides (face button order, Enter/Space/Escape behavior, etc.)
 * are declared by retrom-runtime in `/api/v1/runtime/catalog` (`remoteKeyMap`)
 * so Retrom Host never hardcodes core IDs.
 */
const DEFAULT_KEY_TO_BUTTON_BIT: Readonly<Record<string, number>> = {
  KeyJ: 0, KeyZ: 0,
  KeyK: 1, KeyX: 1,
  KeyL: 2, KeyU: 2,
  KeyI: 3, KeyC: 3,
  KeyQ: 4, KeyE: 5,
  KeyO: 6, Digit7: 6,
  KeyP: 7, Digit8: 7,
  Digit5: 8, Digit6: 8, ShiftRight: 8, ShiftLeft: 8, Backspace: 8,
  Digit1: 9, Digit2: 9, Enter: 9, NumpadEnter: 9,
  KeyW: 12, ArrowUp: 12,
  KeyS: 13, ArrowDown: 13,
  KeyA: 14, ArrowLeft: 14,
  KeyD: 15, ArrowRight: 15,
};

export function resolveKeyboardButtonMap(
  remoteKeyMap?: Readonly<Record<string, number>>,
): Readonly<Record<string, number>> {
  if (!remoteKeyMap) {
    return DEFAULT_KEY_TO_BUTTON_BIT;
  }
  const merged: Record<string, number> = { ...DEFAULT_KEY_TO_BUTTON_BIT };
  for (const [code, bit] of Object.entries(remoteKeyMap)) {
    if (Number.isInteger(bit) && bit >= 0 && bit <= 16) {
      merged[code] = bit;
    }
  }
  return merged;
}

type KeyActionTarget =
  | { kind: "button"; bit: number }
  | { kind: "axis"; axis: 0 | 1 | 2 | 3; dir: -1 | 1 };

function buildCustomKeyboardTargets(
  keyboard: NonNullable<RuntimePortInputMappingV1["keyboard"]>,
): Map<string, KeyActionTarget[]> {
  const result = new Map<string, KeyActionTarget[]>();
  for (const [action, codes] of Object.entries(keyboard)) {
    if (!codes?.length) { continue; }
    const bit = ACTION_TO_BUTTON[action as RuntimeCanonicalActionV1];
    const axis = ACTION_TO_AXIS[action as RuntimeCanonicalActionV1];
    const target: KeyActionTarget | null = bit !== undefined
      ? { kind: "button", bit }
      : axis
        ? { kind: "axis", axis: axis.axis, dir: axis.dir }
        : null;
    if (!target) { continue; }
    for (const code of codes) {
      const list = result.get(code) ?? [];
      list.push(target);
      result.set(code, list);
    }
  }
  return result;
}

const EMPTY_STATE: RuntimeStandardGamepadStateV1 = {
  buttonsMask: 0,
  axes: [0, 0, 0, 0],
};

export class RemoteInputSampler {
  private readonly defaultKeyMap: Readonly<Record<string, number>>;
  private customKeyTargets: Map<string, KeyActionTarget[]> | null = null;
  private customGamepadMap: RuntimePortInputMappingV1["gamepad"] | null = null;
  private readonly pressedKeys = new Set<string>();
  private virtualMask = 0;
  private timer: number | null = null;
  private seq = 0;
  private lastMask = 0;
  private lastAxes: [number, number, number, number] = [0, 0, 0, 0];
  private lastSentAt = 0;
  private suppressed = false;
  private blurred = false;
  private everFocused = false;

  constructor(
    private readonly sendPacket: (bytes: ArrayBuffer) => void,
    options?: {
      remoteKeyMap?: Readonly<Record<string, number>>;
      portMapping?: RuntimePortInputMappingV1 | null;
      initialSeq?: number;
    },
  ) {
    this.defaultKeyMap = resolveKeyboardButtonMap(options?.remoteKeyMap);
    if (options?.portMapping) {
      this.applyPortMapping(options.portMapping);
    }
    if (typeof options?.initialSeq === "number" && Number.isFinite(options.initialSeq)) {
      this.seq = options.initialSeq & 0xffff;
    }
  }

  setPortMapping(mapping: RuntimePortInputMappingV1 | null) {
    this.pressedKeys.clear();
    this.applyPortMapping(mapping);
    this.emitRelease();
  }

  private applyPortMapping(mapping: RuntimePortInputMappingV1 | null) {
    this.customKeyTargets = mapping?.keyboard ? buildCustomKeyboardTargets(mapping.keyboard) : null;
    this.customGamepadMap = mapping?.gamepad ?? null;
  }

  getSequence(): number {
    return this.seq;
  }

  start() {
    if (this.timer !== null) {
      return;
    }
    this.blurred = typeof document !== "undefined" && Boolean(document.hidden);
    this.everFocused = typeof document !== "undefined" && typeof document.hasFocus === "function" && document.hasFocus();
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    window.addEventListener("focus", this.onFocus);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    this.timer = window.setInterval(this.tick, SAMPLE_INTERVAL_MS);
  }

  stop() {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    window.removeEventListener("focus", this.onFocus);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.pressedKeys.clear();
    this.virtualMask = 0;
    this.blurred = false;
    this.everFocused = false;
    this.emitRelease();
  }

  setSuppressed(value: boolean) {
    if (this.suppressed === value) {
      return;
    }
    this.suppressed = value;
    if (value) {
      this.pressedKeys.clear();
      this.virtualMask = 0;
      this.emitRelease();
    }
  }

  setVirtualButton(bit: number, pressed: boolean) {
    if (bit < 0 || bit > 16) {
      return;
    }
    if (pressed) {
      this.virtualMask |= 1 << bit;
    } else {
      this.virtualMask &= ~(1 << bit);
    }
    this.tick();
  }

  private hasKeyBinding(code: string): boolean {
    if (this.customKeyTargets) {
      return this.customKeyTargets.has(code);
    }
    return code in this.defaultKeyMap;
  }

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (this.suppressed || isEditableTarget(event.target)) {
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (this.hasKeyBinding(event.code)) {
      event.preventDefault();
      this.pressedKeys.add(event.code);
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent) => {
    this.pressedKeys.delete(event.code);
  };

  private readonly onBlur = () => {
    this.blurred = true;
    this.pressedKeys.clear();
    this.virtualMask = 0;
    this.emitRelease();
  };

  private readonly onFocus = () => {
    this.everFocused = true;
    this.blurred = false;
  };

  private readonly onVisibilityChange = () => {
    if (document.hidden) {
      this.onBlur();
    } else if (typeof document.hasFocus === "function" && document.hasFocus()) {
      this.onFocus();
    }
  };

  private isGamepadActive(): boolean {
    if (typeof document === "undefined") {
      return !this.blurred;
    }
    if (document.hidden || document.visibilityState === "hidden") {
      return false;
    }
    if (typeof document.hasFocus === "function" && document.hasFocus()) {
      this.everFocused = true;
      this.blurred = false;
      return true;
    }
    if (this.everFocused) {
      return false;
    }
    return !this.blurred;
  }

  private readonly tick = () => {
    if (this.suppressed) {
      return;
    }
    const now = performance.now();
    const state = this.sample();
    const changed =
      state.buttonsMask !== this.lastMask ||
      Math.abs(state.axes[0] - this.lastAxes[0]) > AXIS_EPSILON ||
      Math.abs(state.axes[1] - this.lastAxes[1]) > AXIS_EPSILON ||
      Math.abs(state.axes[2] - this.lastAxes[2]) > AXIS_EPSILON ||
      Math.abs(state.axes[3] - this.lastAxes[3]) > AXIS_EPSILON;
    if (!changed && now - this.lastSentAt < KEEPALIVE_INTERVAL_MS) {
      return;
    }
    this.lastMask = state.buttonsMask;
    this.lastAxes = [state.axes[0], state.axes[1], state.axes[2], state.axes[3]];
    this.lastSentAt = now;
    this.seq = (this.seq + 1) & 0xffff;
    this.sendPacket(encodeRemoteInputPacket(INPUT_MSG_GAMEPAD, this.seq, state, now));
  };

  private emitRelease() {
    this.lastMask = 0;
    this.lastAxes = [0, 0, 0, 0];
    this.lastSentAt = performance.now();
    this.seq = (this.seq + 1) & 0xffff;
    this.sendPacket(encodeRemoteInputPacket(INPUT_MSG_RELEASE, this.seq, EMPTY_STATE, this.lastSentAt));
  }

  private sample(): RuntimeStandardGamepadStateV1 {
    const kb = this.sampleKeyboard();
    const mask = this.sampleGamepads(kb.mask, kb.axes);
    return { buttonsMask: mask >>> 0, axes: kb.axes };
  }

  private sampleKeyboard(): { mask: number; axes: [number, number, number, number] } {
    let mask = this.virtualMask;
    const kbAxisNeg = [0, 0, 0, 0];
    const kbAxisPos = [0, 0, 0, 0];
    if (this.customKeyTargets) {
      for (const code of this.pressedKeys) {
        for (const target of this.customKeyTargets.get(code) ?? []) {
          if (target.kind === "button") { mask |= 1 << target.bit; }
          else if (target.dir < 0) { kbAxisNeg[target.axis] = 1; }
          else { kbAxisPos[target.axis] = 1; }
        }
      }
    } else {
      for (const code of this.pressedKeys) {
        const bit = this.defaultKeyMap[code];
        if (bit !== undefined) { mask |= 1 << bit; }
      }
    }
    return {
      mask,
      axes: [
        kbAxisPos[0]! - kbAxisNeg[0]!,
        kbAxisPos[1]! - kbAxisNeg[1]!,
        kbAxisPos[2]! - kbAxisNeg[2]!,
        kbAxisPos[3]! - kbAxisNeg[3]!,
      ],
    };
  }

  private sampleGamepads(mask: number, axes: [number, number, number, number]): number {
    if (!this.isGamepadActive()) {
      return mask;
    }
    const pads = typeof navigator.getGamepads === "function" ? navigator.getGamepads() : [];
    const pad = Array.from(pads).find((item): item is Gamepad => Boolean(item?.connected));
    if (!pad) { return mask; }
    if (this.customGamepadMap) {
      return mergeRemappedGamepad(pad, this.customGamepadMap, mask, axes);
    }
    let nextMask = mask;
    for (let i = 0; i < Math.min(17, pad.buttons.length); i++) {
      const button = pad.buttons[i];
      if (button && (button.pressed || button.value >= BUTTON_PRESS_THRESHOLD)) {
        nextMask |= 1 << i;
      }
    }
    for (let i = 0; i < Math.min(4, pad.axes.length); i++) {
      const v = pad.axes[i] ?? 0;
      if (Math.abs(v) > Math.abs(axes[i]!)) { axes[i] = v; }
    }
    return nextMask;
  }
}

function readGamepadSourceMagnitude(pad: Gamepad, source: RuntimeGamepadSourceV1): number {
  if (source.kind === "button") {
    const btn = pad.buttons[source.index];
    if (!btn) { return 0; }
    return btn.pressed ? Math.max(btn.value || 1, 1) : (btn.value >= BUTTON_PRESS_THRESHOLD ? btn.value : 0);
  }
  const raw = pad.axes[source.index] ?? 0;
  if (!Number.isFinite(raw)) { return 0; }
  const directional = source.dir < 0 ? -raw : raw;
  return directional > 0 ? Math.min(1, directional) : 0;
}

function mergeRemappedGamepad(
  pad: Gamepad,
  gamepadMap: NonNullable<RuntimePortInputMappingV1["gamepad"]>,
  mask: number,
  axes: [number, number, number, number],
): number {
  let nextMask = mask;
  const axisNeg = [0, 0, 0, 0];
  const axisPos = [0, 0, 0, 0];
  for (const [action, sources] of Object.entries(gamepadMap)) {
    if (!sources?.length) { continue; }
    let mag = 0;
    for (const src of sources) {
      const candidate = readGamepadSourceMagnitude(pad, src);
      if (candidate > mag) { mag = candidate; }
    }
    const bit = ACTION_TO_BUTTON[action as RuntimeCanonicalActionV1];
    if (bit !== undefined) {
      if (mag >= AXIS_DIGITAL_THRESHOLD) { nextMask |= 1 << bit; }
      continue;
    }
    const axisTarget = ACTION_TO_AXIS[action as RuntimeCanonicalActionV1];
    if (axisTarget) {
      if (axisTarget.dir < 0) {
        axisNeg[axisTarget.axis] = Math.max(axisNeg[axisTarget.axis]!, mag);
      } else {
        axisPos[axisTarget.axis] = Math.max(axisPos[axisTarget.axis]!, mag);
      }
    }
  }
  for (let i = 0; i < 4; i += 1) {
    const mapped = Math.max(-1, Math.min(1, axisPos[i]! - axisNeg[i]!));
    if (Math.abs(mapped) > Math.abs(axes[i]!)) { axes[i] = mapped; }
  }
  return nextMask;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

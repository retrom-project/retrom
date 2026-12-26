import type { RuntimeStandardGamepadStateV1 } from "@/features/player/runtime/contract";
import {
  encodeRemoteInputPacket,
  INPUT_MSG_GAMEPAD,
  INPUT_MSG_RELEASE,
} from "./protocol";

const SAMPLE_INTERVAL_MS = 8; // 125Hz polling for low input latency
const KEEPALIVE_INTERVAL_MS = 100;
const AXIS_EPSILON = 0.02;

/**
 * Default desktop keyboard -> W3C Standard Gamepad button bit index mapping.
 * Core-specific overrides (face button order, Enter/Space/Escape behavior, etc.)
 * are declared by retrom-runtime in `/api/v1/runtime/catalog` (`remoteKeyMap`)
 * so Retrom Host never hardcodes core IDs.
 */
const DEFAULT_KEY_TO_BUTTON_BIT: Readonly<Record<string, number>> = {
  KeyJ: 0,
  KeyZ: 0,
  KeyK: 1,
  KeyX: 1,
  KeyL: 2,
  KeyU: 2,
  KeyI: 3,
  KeyC: 3,
  KeyQ: 4, // LB
  KeyE: 5, // RB
  KeyO: 6, // LT
  Digit7: 6,
  KeyP: 7, // RT
  Digit8: 7,
  Digit5: 8, // Select / Coin
  Digit6: 8,
  ShiftRight: 8,
  ShiftLeft: 8,
  Backspace: 8,
  Digit1: 9, // Start
  Digit2: 9,
  Enter: 9,
  NumpadEnter: 9,
  KeyW: 12, // D-Pad Up
  ArrowUp: 12,
  KeyS: 13, // D-Pad Down
  ArrowDown: 13,
  KeyA: 14, // D-Pad Left
  ArrowLeft: 14,
  KeyD: 15, // D-Pad Right
  ArrowRight: 15,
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

const EMPTY_STATE: RuntimeStandardGamepadStateV1 = {
  buttonsMask: 0,
  axes: [0, 0, 0, 0],
};

export class RemoteInputSampler {
  private readonly keyMap: Readonly<Record<string, number>>;
  private readonly pressedKeys = new Set<string>();
  private virtualMask = 0;
  private timer: number | null = null;
  private seq = 0;
  private lastMask = 0;
  private lastAxes: [number, number, number, number] = [0, 0, 0, 0];
  private lastSentAt = 0;
  private suppressed = false;

  constructor(
    private readonly sendPacket: (bytes: ArrayBuffer) => void,
    options?: {
      remoteKeyMap?: Readonly<Record<string, number>>;
      initialSeq?: number;
    },
  ) {
    this.keyMap = resolveKeyboardButtonMap(options?.remoteKeyMap);
    if (typeof options?.initialSeq === "number" && Number.isFinite(options.initialSeq)) {
      this.seq = options.initialSeq & 0xffff;
    }
  }

  getSequence(): number {
    return this.seq;
  }

  start() {
    if (this.timer !== null) {
      return;
    }
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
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
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.pressedKeys.clear();
    this.virtualMask = 0;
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

  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (this.suppressed || isEditableTarget(event.target)) {
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (event.code in this.keyMap) {
      event.preventDefault();
      this.pressedKeys.add(event.code);
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent) => {
    this.pressedKeys.delete(event.code);
  };

  private readonly onBlur = () => {
    this.pressedKeys.clear();
    this.virtualMask = 0;
    this.emitRelease();
  };

  private readonly onVisibilityChange = () => {
    if (document.hidden) {
      this.onBlur();
    }
  };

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
    let mask = this.virtualMask;
    for (const code of this.pressedKeys) {
      const bit = this.keyMap[code];
      if (bit !== undefined) {
        mask |= 1 << bit;
      }
    }
    const axes: [number, number, number, number] = [0, 0, 0, 0];
    const pads = typeof navigator.getGamepads === "function" ? navigator.getGamepads() : [];
    for (const pad of pads) {
      if (!pad || !pad.connected) {
        continue;
      }
      for (let i = 0; i < Math.min(17, pad.buttons.length); i++) {
        const button = pad.buttons[i];
        if (button && (button.pressed || button.value >= 0.5)) {
          mask |= 1 << i;
        }
      }
      for (let i = 0; i < Math.min(4, pad.axes.length); i++) {
        axes[i] = pad.axes[i] ?? 0;
      }
      break;
    }
    return { buttonsMask: mask >>> 0, axes };
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

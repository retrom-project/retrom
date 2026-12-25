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
 * Base desktop keyboard -> W3C Standard Gamepad button bit index mapping
 * (D-Pad, shoulders, Coin/Select, Start). Face buttons (J/K/L/I & Z/X/U/C) are
 * resolved per core so P2 keyboard matches P1's `playerOneKeyboard` (Slot 0=J,
 * Slot 8=K, Slot 1=L, Slot 9=I) 1:1 even on letter-swapped cores like NES/SNES/GBA,
 * while P2 physical USB/BT gamepads keep raw W3C bits matching P1's gamepad.
 */
const BASE_KEY_TO_BUTTON_BIT: Readonly<Record<string, number>> = {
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

const POSITIONAL_EJS_CORES = new Set([
  "daphne", "dosbox_pure", "flycast", "neocd", "o2em", "puae",
  "fbalpha", "fbneo", "fbalpha2012_cps1", "fbalpha2012_cps2", "mame2003", "mame2003_plus",
  "supermodel", "pcsx_rearmed", "mednafen_psx_hw", "ppsspp",
  "atari800", "a5200", "freechaf", "hatarib",
  "vice_x128", "vice_x64", "vice_x64sc", "vice_xpet", "vice_xplus4", "vice_xvic",
]);

const PRIMARY_BUTTON_EJS_CORES = new Set([
  "mednafen_ngp", "smsplus", "prosystem", "stella2014", "81", "theodore",
]);

function faceMap(j: number, k: number, l: number, i: number, overrides?: Record<string, number>) {
  return {
    ...BASE_KEY_TO_BUTTON_BIT,
    KeyJ: j,
    KeyZ: j,
    KeyK: k,
    KeyX: k,
    KeyL: l,
    KeyU: l,
    KeyI: i,
    KeyC: i,
    ...overrides,
  };
}

const SPECIAL_EJS_KEY_MAPS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  mupen64plus_next: faceMap(0, 2, 1, 3),
  parallel_n64: faceMap(0, 2, 1, 3),
  genesis_plus_gx: faceMap(1, 5, 0, 3),
  genesis_plus_gx_wide: faceMap(1, 5, 0, 3),
  picodrive: faceMap(1, 5, 0, 3),
  yabause: faceMap(1, 5, 0, 2),
  opera: faceMap(1, 2, 0, 3),
  same_cdi: faceMap(1, 2, 0, 3),
  quasi88: faceMap(1, 9, 3, 2, { Digit1: 0, Digit2: 0, Enter: 0, NumpadEnter: 0 }),
};

const POSITIONAL_KEY_MAP = faceMap(0, 1, 2, 3);
const PRIMARY_BUTTON_KEY_MAP = faceMap(0, 1, 3, 2);
const LETTER_ORIENTED_KEY_MAP = faceMap(1, 0, 3, 2);

const NXENGINE_KEY_MAP = faceMap(0, 1, 2, 3, {
  Enter: 0,
  NumpadEnter: 0,
  Space: 0,
  Escape: 8,
});

const CONFIRM_ON_A_KEY_MAP = faceMap(0, 1, 2, 3, {
  Enter: 0,
  NumpadEnter: 0,
  Space: 0,
  Escape: 1,
});

const SPACE_ON_A_KEY_MAP = faceMap(0, 1, 2, 3, {
  Space: 0,
  Escape: 1,
});

const POKEMINI_KEY_MAP = faceMap(0, 1, 2, 3, {
  Space: 8,
});

// retrom-runtime cores where P1 Enter/Space confirms via W3C button 0 (A) and
// Escape cancels via button 1 (B) rather than Start (button 9).
const CONFIRM_ON_A_RUNTIME_CORES = new Set([
  "butterscotch_gamemaker", "butterscotch",
  "rpgmaker_2000", "rpgmaker_2003", "rpgmaker_xp", "rpgmaker_vx", "rpgmaker_vx_ace",
  "rpgmaker_mv", "rpgmaker_mz", "rpgmaker",
  "wolf", "wolf_web",
  "renpy", "renpy_web",
  "catsystem2", "catsystem2_web",
  "vmrp",
  "j2me",
  "eka2l1",
  "samcoupe", "samcoupeweb",
]);

const SPACE_ON_A_RUNTIME_CORES = new Set([
  "flash_ruffle", "ruffle",
  "msx_webmsx", "webmsx",
]);

/**
 * Resolves P2 keyboard -> W3C button bit indices for the room's runtime core.
 * - For EmulatorJS: inverse of `gamepadControls(core)` so `J/K/L/I` land on
 *   RetroPad slots `0/8/1/9` just like P1's `playerOneKeyboard`.
 * - For retrom-runtime: aligns Enter/Space/Escape with each core's native P1
 *   keyboard/gamepad mapping (e.g. NXEngine / Undertale / RPG Maker map Enter
 *   to confirm button 0 instead of Start button 9).
 */
export function resolveKeyboardButtonMap(
  providerId?: string,
  coreId?: string,
): Readonly<Record<string, number>> {
  const normalized = (coreId ?? "").replaceAll("-", "_");
  if (providerId !== "emulatorjs") {
    return resolveRetromRuntimeKeyMap(normalized);
  }
  const core = normalized.startsWith("flycast_") ? "flycast"
    : normalized === "genesis_plus_gx_cd" ? "genesis_plus_gx"
    : normalized;

  if (POSITIONAL_EJS_CORES.has(core)) {
    return POSITIONAL_KEY_MAP;
  }
  if (PRIMARY_BUTTON_EJS_CORES.has(core)) {
    return PRIMARY_BUTTON_KEY_MAP;
  }
  return SPECIAL_EJS_KEY_MAPS[core] ?? LETTER_ORIENTED_KEY_MAP;
}

function resolveRetromRuntimeKeyMap(core: string): Readonly<Record<string, number>> {
  if (core === "nxengine") {
    return NXENGINE_KEY_MAP;
  }
  if (CONFIRM_ON_A_RUNTIME_CORES.has(core)) {
    return CONFIRM_ON_A_KEY_MAP;
  }
  if (SPACE_ON_A_RUNTIME_CORES.has(core)) {
    return SPACE_ON_A_KEY_MAP;
  }
  if (core === "gbe_pokemini" || core === "gbe_plus") {
    return POKEMINI_KEY_MAP;
  }
  return POSITIONAL_KEY_MAP;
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
    options?: { providerId?: string; coreId?: string; initialSeq?: number },
  ) {
    this.keyMap = resolveKeyboardButtonMap(options?.providerId, options?.coreId);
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

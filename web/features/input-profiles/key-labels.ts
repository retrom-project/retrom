import type { GamepadSource } from "./types";

const SPECIAL_KEY_LABELS: Readonly<Record<string, string>> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Space: "Space",
  Enter: "Enter",
  NumpadEnter: "Num Enter",
  Backspace: "Backspace",
  Tab: "Tab",
  Escape: "Esc",
  ShiftLeft: "L-Shift",
  ShiftRight: "R-Shift",
  ControlLeft: "L-Ctrl",
  ControlRight: "R-Ctrl",
  AltLeft: "L-Alt",
  AltRight: "R-Alt",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  NumpadAdd: "Num +",
  NumpadSubtract: "Num -",
  NumpadMultiply: "Num *",
  NumpadDivide: "Num /",
  NumpadDecimal: "Num .",
};

export function formatKeyCode(code: string): string {
  if (code in SPECIAL_KEY_LABELS) {
    return SPECIAL_KEY_LABELS[code]!;
  }
  if (code.startsWith("Key") && code.length === 4) {
    return code.slice(3);
  }
  if (code.startsWith("Digit") && code.length === 6) {
    return code.slice(5);
  }
  if (code.startsWith("Numpad") && code.length === 7) {
    return `Num ${code.slice(6)}`;
  }
  return code;
}

const GAMEPAD_BUTTON_LABELS: Readonly<Record<number, string>> = {
  0: "A / ×",
  1: "B / ○",
  2: "X / □",
  3: "Y / △",
  4: "L1 / LB",
  5: "R1 / RB",
  6: "L2 / LT",
  7: "R2 / RT",
  8: "Select",
  9: "Start",
  10: "L3",
  11: "R3",
  12: "十字键 ↑",
  13: "十字键 ↓",
  14: "十字键 ←",
  15: "十字键 →",
  16: "Home",
};

const GAMEPAD_AXIS_LABELS: Readonly<Record<string, string>> = {
  "0:-1": "左摇杆 ←",
  "0:1": "左摇杆 →",
  "1:-1": "左摇杆 ↑",
  "1:1": "左摇杆 ↓",
  "2:-1": "右摇杆 ←",
  "2:1": "右摇杆 →",
  "3:-1": "右摇杆 ↑",
  "3:1": "右摇杆 ↓",
};

export function formatGamepadSource(source: GamepadSource): string {
  if (source.kind === "button") {
    return GAMEPAD_BUTTON_LABELS[source.index] ?? `按键 ${source.index}`;
  }
  const key = `${source.index}:${source.dir ?? 1}`;
  return GAMEPAD_AXIS_LABELS[key] ?? `轴 ${source.index} (${source.dir === -1 ? "-" : "+"})`;
}

export function gamepadSourceKey(source: GamepadSource): string {
  return source.kind === "button"
    ? `b:${source.index}`
    : `a:${source.index}:${source.dir ?? 1}`;
}

export function sameGamepadSource(a: GamepadSource, b: GamepadSource): boolean {
  return gamepadSourceKey(a) === gamepadSourceKey(b);
}

import type { GamepadSource } from "./types";

const BUTTON_THRESHOLD = 0.55;
const AXIS_DELTA_THRESHOLD = 0.65;
const AXIS_ABS_THRESHOLD = 0.65;

function readPhysicalPads(): Array<Gamepad | null> {
  if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") {
    return [];
  }
  return Array.from(navigator.getGamepads());
}

function isButtonDown(button: GamepadButton | undefined): boolean {
  return Boolean(button && (button.pressed || button.value >= BUTTON_THRESHOLD));
}

function detectPadSourceDelta(
  pad: Gamepad,
  prevButtons: boolean[],
  prevAxes: number[],
): GamepadSource | null {
  for (let i = 0; i < Math.min(17, pad.buttons.length); i += 1) {
    const down = isButtonDown(pad.buttons[i]);
    const rising = down && !prevButtons[i];
    prevButtons[i] = down;
    if (rising) { return { kind: "button", index: i }; }
  }
  for (let i = 0; i < Math.min(4, pad.axes.length); i += 1) {
    const val = Number.isFinite(pad.axes[i]) ? pad.axes[i]! : 0;
    const base = prevAxes[i] ?? 0;
    if (Math.abs(val) >= AXIS_ABS_THRESHOLD && Math.abs(val - base) >= AXIS_DELTA_THRESHOLD) {
      return { kind: "axis", index: i, dir: val < 0 ? -1 : 1 };
    }
  }
  return null;
}

export function startGamepadSourceCapture(options: {
  preferredIndex?: number | null;
  onCapture: (source: GamepadSource) => void;
}): () => void {
  let stopped = false;
  let rafId = 0;

  const baselineButtons = new Map<number, boolean[]>();
  const baselineAxes = new Map<number, number[]>();

  const recordBaseline = (pad: Gamepad) => {
    baselineButtons.set(pad.index, pad.buttons.map(isButtonDown));
    baselineAxes.set(pad.index, Array.from(pad.axes, (v) => (Number.isFinite(v) ? v : 0)));
  };
  for (const pad of readPhysicalPads()) {
    if (pad?.connected) { recordBaseline(pad); }
  }

  const tick = () => {
    if (stopped) { return; }
    const pads = readPhysicalPads().filter((pad): pad is Gamepad => Boolean(pad?.connected));
    const ordered = options.preferredIndex !== undefined && options.preferredIndex !== null
      ? [...pads].sort((a, b) => (a.index === options.preferredIndex ? -1 : b.index === options.preferredIndex ? 1 : a.index - b.index))
      : pads;

    for (const pad of ordered) {
      const prevButtons = baselineButtons.get(pad.index);
      const prevAxes = baselineAxes.get(pad.index);
      if (!prevButtons || !prevAxes) { recordBaseline(pad); continue; }
      const hit = detectPadSourceDelta(pad, prevButtons, prevAxes);
      if (hit) { stopped = true; options.onCapture(hit); return; }
    }
    rafId = window.requestAnimationFrame(tick);
  };

  rafId = window.requestAnimationFrame(tick);
  return () => {
    stopped = true;
    window.cancelAnimationFrame(rafId);
  };
}

export function startGamepadClaimCapture(
  onClaim: (physicalIndex: number) => void,
  onTimeout: () => void,
  timeoutMs = 5000,
): () => void {
  let stopped = false;
  let rafId = 0;
  const baseline = new Map<number, boolean[]>();
  for (const pad of readPhysicalPads()) {
    if (pad?.connected) {
      baseline.set(pad.index, pad.buttons.map(isButtonDown));
    }
  }

  const timer = window.setTimeout(() => {
    if (stopped) { return; }
    stopped = true;
    window.cancelAnimationFrame(rafId);
    onTimeout();
  }, timeoutMs);

  const tick = () => {
    if (stopped) { return; }
    for (const pad of readPhysicalPads()) {
      if (!pad?.connected) { continue; }
      const prev = baseline.get(pad.index);
      if (!prev) {
        baseline.set(pad.index, pad.buttons.map(isButtonDown));
        continue;
      }
      for (let i = 0; i < Math.min(17, pad.buttons.length); i += 1) {
        const down = isButtonDown(pad.buttons[i]);
        if (down && !prev[i]) {
          stopped = true;
          window.clearTimeout(timer);
          onClaim(pad.index);
          return;
        }
        prev[i] = down;
      }
    }
    rafId = window.requestAnimationFrame(tick);
  };

  rafId = window.requestAnimationFrame(tick);
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    window.cancelAnimationFrame(rafId);
  };
}

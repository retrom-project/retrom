import type { GamepadSnapshot } from "./input-model";

export type GamepadFrame = Readonly<{
  gamepads: readonly GamepadSnapshot[];
  nowMs: number;
  suspended: boolean;
}>;

export type GamepadFrameListener = (frame: GamepadFrame) => void;

export interface GamepadFrameSource {
  subscribe(listener: GamepadFrameListener): () => void;
}

function snapshot(gamepad: Gamepad): GamepadSnapshot {
  return {
    axes: Array.from(gamepad.axes, (value) =>
      Number.isFinite(value) ? value : Number.NaN,
    ),
    buttons: Array.from(gamepad.buttons, (button) => ({
      pressed: button.pressed,
      value: button.value,
    })),
    connected: gamepad.connected,
    index: gamepad.index,
    mapping: gamepad.mapping,
  };
}

export class BrowserGamepadSource implements GamepadFrameSource {
  private listeners = new Set<GamepadFrameListener>();
  private animationFrame: number | null = null;
  private suspended = false;

  subscribe(listener: GamepadFrameListener) {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.suspended = false;
      document.addEventListener("visibilitychange", this.visibilityChanged);
      document.addEventListener("focusin", this.focusChanged);
      window.addEventListener("blur", this.windowBlurred);
      window.addEventListener("focus", this.focusChanged);
      window.addEventListener("gamepadconnected", this.connectionChanged);
      window.addEventListener("gamepaddisconnected", this.connectionChanged);
      this.schedule();
    } else if (this.suspended) {
      listener({ gamepads: [], nowMs: performance.now(), suspended: true });
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.stop();
      }
    };
  }

  private readonly tick = (nowMs: number) => {
    this.animationFrame = null;
    if (document.visibilityState === "visible" && document.hasFocus()) {
      this.emitActive(nowMs);
    } else if (!this.suspended) {
      this.suspended = true;
      this.emit({ gamepads: [], nowMs, suspended: true });
    }
    this.schedule();
  };

  private readonly visibilityChanged = () => {
    if (document.visibilityState !== "visible") {
      this.emitSuspended();
    } else {
      this.resumeIfActive();
    }
  };

  private readonly windowBlurred = () => {
    if (
      document.visibilityState === "visible" &&
      document.hasFocus() &&
      document.activeElement?.tagName === "IFRAME"
    ) {
      return;
    }
    this.emitSuspended();
  };

  private readonly focusChanged = () => this.resumeIfActive();
  private readonly connectionChanged = () => this.schedule();

  private resumeIfActive() {
    if (this.suspended && document.visibilityState === "visible" && document.hasFocus()) {
      this.emitActive(performance.now());
    }
  }

  private emitActive(nowMs: number) {
    this.suspended = false;
    const gamepads = Array.from(navigator.getGamepads?.() ?? [])
      .filter((value): value is Gamepad => value !== null)
      .map(snapshot);
    this.emit({ gamepads, nowMs, suspended: false });
  }

  private emitSuspended() {
    if (this.suspended) {
      return;
    }
    this.suspended = true;
    this.emit({ gamepads: [], nowMs: performance.now(), suspended: true });
  }

  private emit(frame: GamepadFrame) {
    for (const listener of this.listeners) {
      listener(frame);
    }
  }

  private schedule() {
    if (this.animationFrame === null && this.listeners.size > 0) {
      this.animationFrame = window.requestAnimationFrame(this.tick);
    }
  }

  private stop() {
    if (this.animationFrame !== null) {
      window.cancelAnimationFrame(this.animationFrame);
    }
    this.animationFrame = null;
    this.suspended = false;
    document.removeEventListener("visibilitychange", this.visibilityChanged);
    document.removeEventListener("focusin", this.focusChanged);
    window.removeEventListener("blur", this.windowBlurred);
    window.removeEventListener("focus", this.focusChanged);
    window.removeEventListener("gamepadconnected", this.connectionChanged);
    window.removeEventListener("gamepaddisconnected", this.connectionChanged);
  }
}

export const browserGamepadSource = new BrowserGamepadSource();

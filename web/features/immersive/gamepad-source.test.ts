import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserGamepadSource, type GamepadFrame } from "./gamepad-source";

function mockGamepad(index = 0, button0Pressed = false): Gamepad {
  return {
    id: `Pad ${index}`,
    index,
    connected: true,
    mapping: "standard",
    timestamp: 100,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, (_, i) => ({
      pressed: i === 0 && button0Pressed,
      touched: i === 0 && button0Pressed,
      value: i === 0 && button0Pressed ? 1 : 0,
    })),
    hapticActuators: [],
    vibrationActuator: null,
  } as unknown as Gamepad;
}

describe("BrowserGamepadSource", () => {
  let rafQueue: FrameRequestCallback[] = [];
  let hasFocusValue = true;
  let visibilityValue: DocumentVisibilityState = "visible";
  let pads: Array<Gamepad | null> = [];
  let originalGetGamepads: Navigator["getGamepads"];

  beforeEach(() => {
    rafQueue = [];
    hasFocusValue = true;
    visibilityValue = "visible";
    pads = [mockGamepad(0, false)];
    originalGetGamepads = navigator.getGamepads;
    Object.defineProperty(navigator, "getGamepads", {
      configurable: true,
      value: () => pads,
    });
    vi.spyOn(document, "hasFocus").mockImplementation(() => hasFocusValue);
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibilityValue);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
  });

  afterEach(() => {
    Object.defineProperty(navigator, "getGamepads", {
      configurable: true,
      value: originalGetGamepads,
    });
    vi.restoreAllMocks();
  });

  function flushFrame(nowMs: number) {
    const next = rafQueue.shift();
    if (!next) { throw new Error("Expected scheduled animation frame"); }
    next(nowMs);
  }

  it("emits suspended once when document loses focus without a top-window blur and resumes on focus return", () => {
    const source = new BrowserGamepadSource();
    const frames: GamepadFrame[] = [];
    const unsubscribe = source.subscribe((frame) => frames.push(frame));

    // Active while focused (e.g., focus inside game iframe).
    flushFrame(16);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.suspended).toBe(false);
    expect(frames[0]?.gamepads).toHaveLength(1);

    // Switching OS focus from game iframe to another browser window flips hasFocus()
    // to false without firing top window blur or changing visibilityState.
    hasFocusValue = false;
    pads = [mockGamepad(0, true)];
    flushFrame(32);
    expect(frames).toHaveLength(2);
    expect(frames[1]).toEqual({ gamepads: [], nowMs: 32, suspended: true });

    // Stays deduplicated on subsequent unfocused frames.
    flushFrame(48);
    expect(frames).toHaveLength(2);

    // Late subscriber during suspended state receives suspended immediately.
    const lateFrames: GamepadFrame[] = [];
    const unsubLate = source.subscribe((frame) => lateFrames.push(frame));
    expect(lateFrames).toHaveLength(1);
    expect(lateFrames[0]?.suspended).toBe(true);

    // Focus returns to this window: polling resumes immediately.
    hasFocusValue = true;
    flushFrame(64);
    expect(frames).toHaveLength(3);
    expect(frames[2]?.suspended).toBe(false);
    expect(frames[2]?.gamepads[0]?.buttons[0]?.pressed).toBe(true);
    expect(lateFrames).toHaveLength(2);
    expect(lateFrames[1]?.suspended).toBe(false);

    unsubLate();
    unsubscribe();
  });

  it("deduplicates blur and hidden visibility events and resets cleanly after full unsubscribe", () => {
    const source = new BrowserGamepadSource();
    const frames: GamepadFrame[] = [];
    const unsubscribe = source.subscribe((frame) => frames.push(frame));

    flushFrame(16);
    window.dispatchEvent(new Event("blur"));
    visibilityValue = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(frames.filter((f) => f.suspended)).toHaveLength(1);

    unsubscribe();

    // Resubscribing while still hidden emits a fresh suspended notification on first frame.
    const nextFrames: GamepadFrame[] = [];
    const unsubscribe2 = source.subscribe((frame) => nextFrames.push(frame));
    flushFrame(32);
    expect(nextFrames).toEqual([{ gamepads: [], nowMs: 32, suspended: true }]);
    unsubscribe2();
  });

  it("ignores top-window blur when focus moves into a child iframe and resumes synchronously on focus return", () => {
    const source = new BrowserGamepadSource();
    const frames: GamepadFrame[] = [];
    const unsubscribe = source.subscribe((frame) => frames.push(frame));

    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const activeElSpy = vi.spyOn(document, "activeElement", "get").mockReturnValue(iframe);
    try {
      flushFrame(16);
      expect(frames).toHaveLength(1);
      expect(frames[0]?.suspended).toBe(false);

      // Moving focus into the game iframe fires blur on window while document.hasFocus() remains true.
      window.dispatchEvent(new Event("blur"));
      expect(frames).toHaveLength(1);

      // Switching to another OS window flips document.hasFocus() to false.
      hasFocusValue = false;
      flushFrame(32);
      expect(frames).toHaveLength(2);
      expect(frames[1]?.suspended).toBe(true);

      // Returning focus to the window resumes synchronously via window focus without waiting for rAF.
      hasFocusValue = true;
      pads = [mockGamepad(0, true)];
      window.dispatchEvent(new Event("focus"));
      expect(frames).toHaveLength(3);
      expect(frames[2]?.suspended).toBe(false);
      expect(frames[2]?.gamepads[0]?.buttons[0]?.pressed).toBe(true);
    } finally {
      activeElSpy.mockRestore();
      iframe.remove();
      unsubscribe();
    }
  });
});

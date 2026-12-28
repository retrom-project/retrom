import { describe, expect, it, vi } from "vitest";
import { decodeRemoteInputPacket, INPUT_MSG_RELEASE } from "./protocol";
import { RemoteInputSampler, resolveKeyboardButtonMap } from "./remote-input-sampler";

describe("resolveKeyboardButtonMap", () => {
  it("falls back to default positional W3C gamepad mapping when no catalog overrides are provided", () => {
    const map = resolveKeyboardButtonMap();
    expect([map.KeyJ, map.KeyK, map.KeyL, map.KeyI]).toEqual([0, 1, 2, 3]);
    expect([map.KeyW, map.KeyS, map.KeyA, map.KeyD]).toEqual([12, 13, 14, 15]);
    expect([map.Digit5, map.Digit1, map.Enter]).toEqual([8, 9, 9]);
  });

  it("merges retrom-runtime catalog remoteKeyMap overrides while ignoring out-of-range bits", () => {
    const map = resolveKeyboardButtonMap({
      KeyJ: 1,
      KeyK: 0,
      KeyL: 3,
      KeyI: 2,
      Enter: 0,
      Escape: 1,
      BadLow: -1,
      BadHigh: 20,
    });
    expect([map.KeyJ, map.KeyK, map.KeyL, map.KeyI]).toEqual([1, 0, 3, 2]);
    expect([map.Enter, map.Escape, map.Digit5]).toEqual([0, 1, 8]);
    expect(map.BadLow).toBeUndefined();
    expect(map.BadHigh).toBeUndefined();
  });
});

describe("RemoteInputSampler sequence monotonicity", () => {
  it("preserves monotonic sequence numbers across stop and recreation via initialSeq", () => {
    const packets: ArrayBuffer[] = [];
    const first = new RemoteInputSampler((bytes) => packets.push(bytes), { initialSeq: 120 });
    first.setVirtualButton(0, true);
    first.stop();
    const afterFirst = first.getSequence();
    expect(afterFirst).toBe(122);

    const second = new RemoteInputSampler((bytes) => packets.push(bytes), { initialSeq: afterFirst });
    second.setVirtualButton(1, true);
    second.stop();

    const decoded = packets.map((buf) => decodeRemoteInputPacket(buf)!);
    expect(decoded.map((p) => p.seq)).toEqual([121, 122, 123, 124]);
    expect(decoded[1].type).toBe(INPUT_MSG_RELEASE);
    expect(decoded[2].state.buttonsMask).toBe(2);
  });

  it("remaps guest keyboard buttons, keyboard axes, and physical gamepad sources via portMapping", () => {
    const packets: ArrayBuffer[] = [];
    const originalGetGamepads = navigator.getGamepads;
    const hasFocusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    Object.defineProperty(navigator, "getGamepads", {
      configurable: true,
      value: () => [
        {
          id: "Guest Pad",
          index: 0,
          connected: true,
          mapping: "standard",
          timestamp: 1,
          axes: [0, 0, 0, 0],
          buttons: Array.from({ length: 17 }, (_, i) => ({
            pressed: i === 2,
            touched: i === 2,
            value: i === 2 ? 1 : 0,
          })),
        },
      ],
    });
    try {
      const sampler = new RemoteInputSampler((bytes) => packets.push(bytes), {
        portMapping: {
          keyboard: { south: ["KeyP"], lstick_up: ["KeyU"] },
          gamepad: { east: [{ kind: "button", index: 2 }] },
        },
      });
      sampler.start();
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyP", key: "p", cancelable: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyU", key: "u", cancelable: true }));
      // Trigger immediate sample
      sampler.setVirtualButton(8, true);
      const latest = decodeRemoteInputPacket(packets[packets.length - 1]!)!;
      // bit 0 (south from KeyP) | bit 1 (east from gamepad button 2) | bit 8 (virtual select)
      expect(latest.state.buttonsMask & ((1 << 0) | (1 << 1) | (1 << 8))).toBe((1 << 0) | (1 << 1) | (1 << 8));
      expect(latest.state.axes[1]).toBeCloseTo(-1, 2);

      // Hot reload emits release packet and switches mapping
      sampler.setPortMapping({ keyboard: { north: ["KeyO"] } });
      expect(decodeRemoteInputPacket(packets[packets.length - 1]!)!.type).toBe(INPUT_MSG_RELEASE);
      sampler.stop();
    } finally {
      hasFocusSpy.mockRestore();
      Object.defineProperty(navigator, "getGamepads", {
        configurable: true,
        value: originalGetGamepads,
      });
    }
  });

  it("ignores physical gamepads when started while unfocused until focus is gained", () => {
    vi.useFakeTimers();
    const packets: ArrayBuffer[] = [];
    const originalGetGamepads = navigator.getGamepads;
    let hasFocus = false;
    const hasFocusSpy = vi.spyOn(document, "hasFocus").mockImplementation(() => hasFocus);
    Object.defineProperty(navigator, "getGamepads", {
      configurable: true,
      value: () => [
        {
          id: "Shared Pad",
          index: 0,
          connected: true,
          mapping: "standard",
          timestamp: 1,
          axes: [0, 0, 0, 0],
          buttons: Array.from({ length: 17 }, (_, i) => ({
            pressed: i === 0 || i === 1,
            touched: i === 0 || i === 1,
            value: i === 0 || i === 1 ? 1 : 0,
          })),
        },
      ],
    });
    try {
      const sampler = new RemoteInputSampler((bytes) => packets.push(bytes));
      sampler.start();
      vi.advanceTimersByTime(150);
      for (const packet of packets) {
        expect(decodeRemoteInputPacket(packet)?.state.buttonsMask).toBe(0);
      }

      hasFocus = true;
      vi.advanceTimersByTime(16);
      expect(decodeRemoteInputPacket(packets.at(-1)!)?.state.buttonsMask).toBe(3);

      sampler.stop();
    } finally {
      hasFocusSpy.mockRestore();
      vi.useRealTimers();
      Object.defineProperty(navigator, "getGamepads", {
        configurable: true,
        value: originalGetGamepads,
      });
    }
  });

  it("ignores physical gamepads while blurred or unfocused and resumes when focus returns", () => {
    vi.useFakeTimers();
    const packets: ArrayBuffer[] = [];
    const originalGetGamepads = navigator.getGamepads;
    let hasFocus = true;
    const hasFocusSpy = vi.spyOn(document, "hasFocus").mockImplementation(() => hasFocus);
    let button0Pressed = true;
    Object.defineProperty(navigator, "getGamepads", {
      configurable: true,
      value: () => [
        {
          id: "Guest Pad",
          index: 0,
          connected: true,
          mapping: "standard",
          timestamp: 1,
          axes: [0, 0, 0, 0],
          buttons: Array.from({ length: 17 }, (_, i) => ({
            pressed: i === 0 && button0Pressed,
            touched: i === 0 && button0Pressed,
            value: i === 0 && button0Pressed ? 1 : 0,
          })),
        },
      ],
    });
    try {
      const sampler = new RemoteInputSampler((bytes) => packets.push(bytes));
      sampler.start();
      vi.advanceTimersByTime(16);
      expect(decodeRemoteInputPacket(packets.at(-1)!)?.state.buttonsMask).toBe(1);

      // Losing window focus releases input and prevents gamepad polling while unfocused.
      hasFocus = false;
      window.dispatchEvent(new Event("blur"));
      expect(decodeRemoteInputPacket(packets.at(-1)!)?.type).toBe(INPUT_MSG_RELEASE);
      const countAtBlur = packets.length;
      vi.advanceTimersByTime(200);
      for (const packet of packets.slice(countAtBlur)) {
        expect(decodeRemoteInputPacket(packet)?.state.buttonsMask).toBe(0);
      }

      // Regaining focus resumes gamepad polling.
      hasFocus = true;
      window.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(16);
      expect(decodeRemoteInputPacket(packets.at(-1)!)?.state.buttonsMask).toBe(1);

      // Losing hasFocus without blur also releases and suppresses gamepad polling.
      hasFocus = false;
      vi.advanceTimersByTime(16);
      expect(decodeRemoteInputPacket(packets.at(-1)!)?.state.buttonsMask).toBe(0);

      button0Pressed = false;
      sampler.stop();
    } finally {
      hasFocusSpy.mockRestore();
      vi.useRealTimers();
      Object.defineProperty(navigator, "getGamepads", {
        configurable: true,
        value: originalGetGamepads,
      });
    }
  });
});

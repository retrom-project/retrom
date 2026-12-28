import { describe, expect, it } from "vitest";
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
      Object.defineProperty(navigator, "getGamepads", {
        configurable: true,
        value: originalGetGamepads,
      });
    }
  });
});

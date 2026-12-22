import { describe, expect, it } from "vitest";
import {
  decodeRemoteInputPacket,
  encodeRemoteInputPacket,
  INPUT_MSG_GAMEPAD,
  isNewerSequence,
  resolveEffectivePort,
} from "./protocol";
import type { Schema } from "@/lib/api/types";

describe("rooms binary input protocol", () => {
  it("round-trips 20-byte gamepad packets accurately", () => {
    const encoded = encodeRemoteInputPacket(
      INPUT_MSG_GAMEPAD,
      42,
      { buttonsMask: (1 << 0) | (1 << 9) | (1 << 15), axes: [0.5, -1, 0.25, 0] },
      123456,
    );
    expect(encoded.byteLength).toBe(20);
    const decoded = decodeRemoteInputPacket(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded!.type).toBe(INPUT_MSG_GAMEPAD);
    expect(decoded!.seq).toBe(42);
    expect(decoded!.state.buttonsMask).toBe((1 << 0) | (1 << 9) | (1 << 15));
    expect(decoded!.state.axes[0]).toBeCloseTo(0.5, 3);
    expect(decoded!.state.axes[1]).toBeCloseTo(-1, 3);
    expect(decoded!.state.axes[2]).toBeCloseTo(0.25, 3);
    expect(decoded!.sentAtMs).toBe(123456);
  });

  it("handles uint16 sequence wraparound correctly", () => {
    expect(isNewerSequence(1, null)).toBe(true);
    expect(isNewerSequence(2, 1)).toBe(true);
    expect(isNewerSequence(1, 2)).toBe(false);
    expect(isNewerSequence(0, 65535)).toBe(true);
    expect(isNewerSequence(65535, 0)).toBe(false);
  });

  it("resolves effective port including P1 handoff", () => {
    const room = {
      seats: {
        ports: [
          { port: 0, userId: "host", assignedAtMs: 1, online: true, reconnecting: false },
          { port: 1, userId: "guest", assignedAtMs: 2, online: true, reconnecting: false },
        ],
        p1HandoffUserId: "spectator",
      },
    } as unknown as Schema<"Room">;
    expect(resolveEffectivePort(room, "guest")).toBe(1);
    expect(resolveEffectivePort(room, "spectator")).toBe(0);
    expect(resolveEffectivePort(room, "other")).toBeNull();
  });
});

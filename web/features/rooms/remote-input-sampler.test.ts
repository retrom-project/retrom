import { describe, expect, it } from "vitest";
import { decodeRemoteInputPacket, INPUT_MSG_RELEASE } from "./protocol";
import { RemoteInputSampler, resolveKeyboardButtonMap } from "./remote-input-sampler";

describe("resolveKeyboardButtonMap", () => {
  it("aligns P2 keyboard J/K/L/I with P1 RetroPad slots 0/8/1/9 on Nintendo EmulatorJS cores (NES/SNES/GBA)", () => {
    for (const core of ["fceumm", "nestopia", "snes9x", "mgba", "gambatte", "desmume"]) {
      const map = resolveKeyboardButtonMap("emulatorjs", core);
      // On Nintendo cores, Host maps BUTTON_2(1)->Slot 0 (B/J), BUTTON_1(0)->Slot 8 (A/K),
      // BUTTON_4(3)->Slot 1 (Y/L), BUTTON_3(2)->Slot 9 (X/I).
      expect(map.KeyJ, core).toBe(1);
      expect(map.KeyK, core).toBe(0);
      expect(map.KeyL, core).toBe(3);
      expect(map.KeyI, core).toBe(2);
      expect(map.Digit5, core).toBe(8);
      expect(map.Digit1, core).toBe(9);
    }
  });

  it("keeps positional J/K/L/I -> bits 0/1/2/3 on arcade/PS1 EmulatorJS cores and retrom-runtime cores", () => {
    for (const [provider, core] of [
      ["emulatorjs", "fbneo"],
      ["emulatorjs", "pcsx_rearmed"],
      ["emulatorjs", "flycast_naomi"],
      ["retrom-runtime", "openbor"],
      ["retrom-runtime", "wasm4"],
      ["retrom-runtime", "fake08"],
    ] as const) {
      const map = resolveKeyboardButtonMap(provider, core);
      expect(map.KeyJ, `${provider}/${core}`).toBe(0);
      expect(map.KeyK, `${provider}/${core}`).toBe(1);
      expect(map.KeyL, `${provider}/${core}`).toBe(2);
      expect(map.KeyI, `${provider}/${core}`).toBe(3);
    }
  });

  it("matches specialized EmulatorJS gamepad profiles (N64, Mega Drive, Saturn, 3DO, PC-88)", () => {
    const n64 = resolveKeyboardButtonMap("emulatorjs", "mupen64plus_next");
    expect([n64.KeyJ, n64.KeyK, n64.KeyL, n64.KeyI]).toEqual([0, 2, 1, 3]);

    const md = resolveKeyboardButtonMap("emulatorjs", "genesis_plus_gx_cd");
    expect([md.KeyJ, md.KeyK, md.KeyL, md.KeyI]).toEqual([1, 5, 0, 3]);

    const saturn = resolveKeyboardButtonMap("emulatorjs", "yabause");
    expect([saturn.KeyJ, saturn.KeyK, saturn.KeyL, saturn.KeyI]).toEqual([1, 5, 0, 2]);

    const pc88 = resolveKeyboardButtonMap("emulatorjs", "quasi88");
    expect([pc88.KeyJ, pc88.KeyK, pc88.KeyL, pc88.KeyI, pc88.Digit1]).toEqual([1, 9, 3, 2, 0]);
  });

  it("maps Enter/Space to confirm button 0 on NXEngine, Undertale, RPG Maker, and VN retrom-runtime cores", () => {
    const nx = resolveKeyboardButtonMap("retrom-runtime", "nxengine");
    expect(nx.Enter).toBe(0);
    expect(nx.NumpadEnter).toBe(0);
    expect(nx.Space).toBe(0);
    expect(nx.KeyZ).toBe(0);
    expect(nx.KeyX).toBe(1);
    expect(nx.Escape).toBe(8);
    expect(nx.Digit1).toBe(9);

    for (const core of ["butterscotch-gamemaker", "rpgmaker-2003", "rpgmaker-vx-ace", "renpy", "vmrp", "eka2l1", "samcoupe"]) {
      const map = resolveKeyboardButtonMap("retrom-runtime", core);
      expect(map.Enter, core).toBe(0);
      expect(map.Space, core).toBe(0);
      expect(map.Escape, core).toBe(1);
    }

    // Cores where Start/Enter really is button 9 retain Enter -> 9.
    for (const core of ["openbor", "fake08", "tic80", "flash-ruffle", "msx-webmsx"]) {
      expect(resolveKeyboardButtonMap("retrom-runtime", core).Enter, core).toBe(9);
    }
    expect(resolveKeyboardButtonMap("retrom-runtime", "flash-ruffle").Space).toBe(0);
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
});

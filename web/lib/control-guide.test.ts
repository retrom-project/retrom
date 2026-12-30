import { describe, expect, it } from "vitest";
import type { Schema } from "@/lib/api/types";
import { controlGuideDeviceLabels, resolveControlGuide } from "./control-guide";

const nesGuide: Schema<"ControlGuide"> = {
  summary: "经典双键布局。",
  schemes: [
    {
      device: "keyboard",
      label: "键盘",
      summary: "默认使用 WASD 移动。",
      groups: [
        {
          title: "方向与动作",
          bindings: [
            { action: "方向移动", keys: ["W", "A", "S", "D"] },
            { action: "A 键", keys: ["K"], note: "确认 / 跳跃" },
          ],
        },
      ],
    },
    {
      device: "gamepad",
      label: "手柄",
      groups: [
        {
          title: "手柄按键",
          bindings: [{ action: "A 键", keys: ["A / ×（下）"] }],
        },
      ],
    },
    {
      device: "touch",
      label: "触屏",
      groups: [
        {
          title: "触控操作",
          bindings: [{ action: "虚拟摇杆", keys: ["左侧摇杆"] }],
        },
      ],
    },
  ],
  byPlatform: {
    gamegear: {
      summary: "Game Gear 掌机双键布局。",
      schemes: [
        {
          device: "keyboard",
          label: "键盘",
          groups: [{ title: "掌机", bindings: [{ action: "按键 1", keys: ["J"] }] }],
        },
      ],
    },
  },
};

const catalog: Schema<"RuntimeCatalog"> = {
  platforms: [
    { id: "nes", name: "NES / Famicom" },
    { id: "gamegear", name: "Game Gear" },
  ],
  cores: [{ id: "fceumm", name: "FCEUmm", platformIds: ["nes", "gamegear"], fingerprint: null }],
  providers: [],
  bindings: [
    {
      coreId: "fceumm",
      providerId: "emulatorjs",
      targetId: "fceumm",
      platformIds: ["nes", "gamegear"],
      contentKinds: ["SINGLE_FILE"],
      controlGuide: nesGuide,
    },
  ],
};

describe("control-guide helpers", () => {
  it("resolves base guide and platform-specific overrides by platformId or platformName", () => {
    const base = resolveControlGuide(catalog, { coreId: "fceumm", platformId: "nes" });
    expect(base?.summary).toBe("经典双键布局。");
    expect(controlGuideDeviceLabels(base)).toEqual(["键盘", "手柄", "触屏"]);

    const overrideById = resolveControlGuide(catalog, { coreId: "fceumm", platformId: "gamegear" });
    expect(overrideById?.summary).toBe("Game Gear 掌机双键布局。");

    const overrideByName = resolveControlGuide(catalog, {
      coreId: "fceumm",
      targetId: "fceumm",
      platformName: "Game Gear",
    });
    expect(overrideByName?.summary).toBe("Game Gear 掌机双键布局。");
  });
});

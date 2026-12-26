import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Schema } from "@/lib/api/types";
import { controlGuideDeviceLabels, resolveControlGuide } from "@/lib/control-guide";
import { ControlGuideSheet } from "./control-guide-sheet";

afterEach(cleanup);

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
  hostShortcuts: [
    { action: "打开游戏菜单", keys: ["Esc"] },
    { action: "暂停 / 继续", keys: ["P"] },
  ],
  notes: ["可在模拟器设置中自定义按键。"],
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

describe("ControlGuideSheet", () => {
  it("renders keycaps, switches device tabs via click and keyboard arrows, and displays shortcuts and notes", () => {
    const onClose = vi.fn();
    render(
      <ControlGuideSheet
        open
        onClose={onClose}
        guide={nesGuide}
        coreName="FCEUmm"
        platformName="NES / Famicom"
      />,
    );

    expect(screen.getByRole("dialog", { name: "按键说明" })).toBeInTheDocument();
    expect(screen.getByText("FCEUmm · NES / Famicom")).toBeInTheDocument();
    expect(screen.getByText("经典双键布局。")).toBeInTheDocument();
    expect(screen.getByText("确认 / 跳跃")).toBeInTheDocument();
    expect(screen.getByText("播放器快捷键")).toBeInTheDocument();
    expect(screen.getByText("Esc")).toBeInTheDocument();
    expect(screen.getByText("可在模拟器设置中自定义按键。")).toBeInTheDocument();

    const keyboardTab = screen.getByRole("tab", { name: "键盘" });
    const gamepadTab = screen.getByRole("tab", { name: "手柄" });
    expect(keyboardTab).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(keyboardTab, { key: "ArrowRight" });
    expect(gamepadTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("A / ×（下）");

    fireEvent.click(screen.getByRole("tab", { name: "触屏" }));
    expect(screen.getByText("左侧摇杆")).toBeInTheDocument();

    fireEvent.click(document.querySelector(".responsive-sheet-close")!);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("defaults to touch scheme when defaultDevice is touch", () => {
    render(
      <ControlGuideSheet
        open
        onClose={vi.fn()}
        guide={nesGuide}
        coreName="FCEUmm"
        placement="bottom"
        defaultDevice="touch"
      />,
    );

    expect(screen.getByRole("tab", { name: "触屏" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("左侧摇杆")).toBeInTheDocument();
  });

  it("renders vector badges for PlayStation face symbols and directional arrow keycaps", () => {
    const pspGuide: Schema<"ControlGuideVariant"> = {
      summary: "含 × / ○ / □ / △ 按键。",
      schemes: [
        {
          device: "keyboard",
          label: "键盘",
          groups: [
            {
              title: "动作与肩键",
              bindings: [
                { action: "十字键", keys: ["↑", "↓", "←", "→"] },
                { action: "× / ○", keys: ["Z", "X"] },
                { action: "□ / △", keys: ["A", "S"] },
              ],
            },
          ],
        },
      ],
    };
    const { container } = render(
      <ControlGuideSheet open onClose={vi.fn()} guide={pspGuide} coreName="PPSSPP" />,
    );

    expect(container.querySelectorAll('[data-symbol="cross"]').length).toBeGreaterThanOrEqual(2);
    expect(container.querySelectorAll('[data-symbol="circle"]').length).toBeGreaterThanOrEqual(2);
    expect(container.querySelectorAll('[data-symbol="square"]').length).toBeGreaterThanOrEqual(2);
    expect(container.querySelectorAll('[data-symbol="triangle"]').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("↑").closest("kbd")?.querySelector("svg")).not.toBeNull();
  });
});

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImmersiveSystemMenu } from "./immersive-system-menu";

const basePreferences = {
  bgmVolume: 0.4,
  bgmMuted: false,
  gameVolume: 0.8,
  gameMuted: true,
};

describe("ImmersiveSystemMenu", () => {
  afterEach(cleanup);
  it("preserves exact dialog and control labels while reflecting muted and danger states", () => {
    const { container } = render(
      <ImmersiveSystemMenu
        announcement=""
        fullscreenActive={false}
        fullscreenSupported
        preferences={basePreferences}
        selectedIndex={6}
        onActivate={vi.fn()}
        onAdjust={vi.fn()}
        onClose={vi.fn()}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByRole("dialog", { name: "系统菜单" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "背景音乐音量提高" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "背景音乐静音" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "联机大厅" })).toBeInTheDocument();
    const exitButton = screen.getByRole("button", { name: "退出沉浸模式" });
    expect(exitButton).toBeInTheDocument();
    expect(exitButton.closest("[data-tone='danger']")).toHaveAttribute("data-selected", "true");

    const mutedControls = container.querySelectorAll("[data-muted='true']");
    expect(mutedControls).toHaveLength(1);
    expect(screen.getByText("未全屏")).toBeInTheDocument();
  });

  it("shows active fullscreen status and live announcement when present", () => {
    render(
      <ImmersiveSystemMenu
        announcement="已进入全屏模式"
        fullscreenActive
        fullscreenSupported
        preferences={basePreferences}
        selectedIndex={4}
        onActivate={vi.fn()}
        onAdjust={vi.fn()}
        onClose={vi.fn()}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByText("已全屏")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("已进入全屏模式");
  });
});

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RemotePlayerBar } from "./remote-player-chrome";

afterEach(cleanup);

function barProps() {
  return {
    gameTitle: "1943",
    statusLine: "已连接 · 2P",
    nextFreePort: null,
    joiningSeat: false,
    muted: false,
    statsOpen: false,
    touchAvailable: false,
    touchEnabled: false,
    onBack: vi.fn(),
    onQuickJoin: vi.fn(),
    onToggleTouch: vi.fn(),
    onToggleStats: vi.fn(),
    onToggleMute: vi.fn(),
    onToggleFullscreen: vi.fn(),
    onTogglePanel: vi.fn(),
  };
}

describe("RemotePlayerBar", () => {
  it("exposes custom keybinding action without a duplicate control guide button", () => {
    const onToggleInputMapping = vi.fn();
    const view = render(
      <RemotePlayerBar
        {...barProps()}
        inputMappingAvailable
        inputMappingOpen={false}
        onToggleInputMapping={onToggleInputMapping}
      />,
    );

    expect(screen.queryByRole("button", { name: "按键说明" })).not.toBeInTheDocument();
    const button = screen.getByRole("button", { name: "自定义按键" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button);
    expect(onToggleInputMapping).toHaveBeenCalledOnce();

    view.rerender(<RemotePlayerBar {...barProps()} inputMappingAvailable={false} />);
    expect(screen.queryByRole("button", { name: "自定义按键" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "按键说明" })).not.toBeInTheDocument();
  });
});

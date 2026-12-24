import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UnseatedSeatNotice } from "./unseated-seat-notice";

afterEach(() => {
  cleanup();
});

it("shows quick-join button when a multiplayer seat is open and calls onQuickJoin", () => {
  const onQuickJoin = vi.fn();
  render(
    <UnseatedSeatNotice
      panelOpen={false}
      maxPlayers={2}
      nextFreePort={1}
      joiningSeat={false}
      onQuickJoin={onQuickJoin}
      onOpenPanel={vi.fn()}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain("尚未选座");
  const joinBtn = screen.getByRole("button", { name: "加入 2P" });
  fireEvent.click(joinBtn);
  expect(onQuickJoin).toHaveBeenCalledTimes(1);
});

it("explains 1P handoff requirement on single-player rooms and opens room panel", () => {
  const onOpenPanel = vi.fn();
  render(
    <UnseatedSeatNotice
      panelOpen={false}
      maxPlayers={1}
      nextFreePort={null}
      joiningSeat={false}
      onQuickJoin={vi.fn()}
      onOpenPanel={onOpenPanel}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain("移交 1P");
  fireEvent.click(screen.getByRole("button", { name: "房间与座位" }));
  expect(onOpenPanel).toHaveBeenCalledTimes(1);
});

it("can be dismissed and re-surfaces when the unseated player presses a gameplay key", () => {
  render(
    <UnseatedSeatNotice
      panelOpen={false}
      maxPlayers={2}
      nextFreePort={1}
      joiningSeat={false}
      onQuickJoin={vi.fn()}
      onOpenPanel={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "收起未入座提示" }));
  expect(screen.queryByRole("status")).toBeNull();

  // Pressing a non-gameplay key keeps it dismissed.
  fireEvent.keyDown(window, { code: "Tab" });
  expect(screen.queryByRole("status")).toBeNull();

  // Pressing a gameplay key brings the notice back with reminder highlight.
  fireEvent.keyDown(window, { code: "Enter" });
  const notice = screen.getByRole("status");
  expect(notice.className).toContain("is-reminded");
});

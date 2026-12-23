import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RoomStatsOverlay } from "./room-stats-overlay";

function setViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
}

function parseTransform(element: HTMLElement): { x: number; y: number } {
  const match = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*0(?:px)?\)/u.exec(element.style.transform);
  if (!match) {
    throw new Error(`unexpected transform: ${element.style.transform}`);
  }
  return { x: Number(match[1]), y: Number(match[2]) };
}

beforeEach(() => {
  setViewport(1280, 720);
});

afterEach(() => {
  cleanup();
});

it("renders nothing when visible is false", () => {
  const { container } = render(
    <RoomStatsOverlay
      visible={false}
      open={false}
      title="联机串流监测"
      items={[]}
      emptyMessage="暂无数据"
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(container.firstChild).toBeNull();
});

it("renders draggable floating orb when collapsed and expands on click", () => {
  const onOpen = vi.fn();
  const onClose = vi.fn();
  render(
    <RoomStatsOverlay
      open={false}
      title="房主推流监测"
      items={[]}
      emptyMessage="暂无客机"
      onOpen={onOpen}
      onClose={onClose}
    />,
  );

  const fab = screen.getByRole("button", { name: "展开房主推流监测" });
  expect(fab).toHaveAttribute("data-player-no-pause", "");
  expect(screen.queryByLabelText("联机串流实时监测面板")).toBeNull();

  fireEvent.click(fab);
  expect(onOpen).toHaveBeenCalledTimes(1);
});

it("moves floating orb on drag without triggering expand on release", () => {
  const onOpen = vi.fn();
  render(
    <RoomStatsOverlay
      open={false}
      title="联机串流监测"
      items={[]}
      emptyMessage="等待串流"
      onOpen={onOpen}
      onClose={vi.fn()}
    />,
  );

  const fab = screen.getByRole("button", { name: "展开联机串流监测" });
  const before = parseTransform(fab);

  fireEvent.pointerDown(fab, { pointerId: 1, button: 0, clientX: before.x + 10, clientY: before.y + 10 });
  fireEvent.pointerMove(fab, { pointerId: 1, clientX: before.x + 210, clientY: before.y + 160 });
  fireEvent.pointerUp(fab, { pointerId: 1, clientX: before.x + 210, clientY: before.y + 160 });
  fireEvent.click(fab);

  expect(onOpen).not.toHaveBeenCalled();
  expect(parseTransform(fab)).toEqual({ x: before.x + 200, y: before.y + 150 });

  fireEvent.click(fab);
  expect(onOpen).toHaveBeenCalledTimes(1);
});

it("clamps expanded panel inside viewport and restores parked orb corner on collapse", () => {
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <RoomStatsOverlay
        open={open}
        title="联机串流监测"
        items={[]}
        emptyMessage="等待串流"
        onOpen={() => setOpen(true)}
        onClose={() => setOpen(false)}
      />
    );
  }

  render(<Harness />);
  const fab = screen.getByRole("button", { name: "展开联机串流监测" });

  // Drag orb all the way to the bottom-right corner.
  fireEvent.pointerDown(fab, { pointerId: 2, button: 0, clientX: 20, clientY: 70 });
  fireEvent.pointerMove(fab, { pointerId: 2, clientX: 1260, clientY: 700 });
  fireEvent.pointerUp(fab, { pointerId: 2, clientX: 1260, clientY: 700 });
  const parked = parseTransform(fab);
  expect(parked).toEqual({ x: 1232, y: 672 });

  // Click to expand: panel must clamp inside 1280x720 viewport.
  fireEvent.click(fab); // suppressed synthetic click from drag
  fireEvent.click(fab); // real click to expand

  const panel = screen.getByLabelText("联机串流实时监测面板");
  const expandedPos = parseTransform(panel);
  expect(expandedPos.x).toBeLessThanOrEqual(1280 - 312 - 8);
  expect(expandedPos.y).toBeLessThanOrEqual(720 - 280 - 8);

  // Collapse back without dragging the panel: orb returns to parked bottom-right corner.
  const collapseBtn = screen.getByRole("button", { name: "收起为悬浮球" });
  expect(collapseBtn).toHaveAttribute("data-player-no-pause", "");
  const header = collapseBtn.closest("header");
  const captureSpy = vi.fn();
  if (header) {
    header.setPointerCapture = captureSpy;
  }
  const svgIcon = collapseBtn.querySelector("svg");
  expect(svgIcon).not.toBeNull();
  if (svgIcon) {
    fireEvent.pointerDown(svgIcon, { pointerId: 3, button: 0, clientX: 100, clientY: 100 });
  }
  expect(captureSpy).not.toHaveBeenCalled();
  fireEvent.click(collapseBtn);

  const restoredFab = screen.getByRole("button", { name: "展开联机串流监测" });
  expect(parseTransform(restoredFab)).toEqual(parked);
});

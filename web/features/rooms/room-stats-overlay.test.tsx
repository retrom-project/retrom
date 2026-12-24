import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RoomStatsOverlay } from "./room-stats-overlay";
import type { RoomStreamStats } from "./webrtc-stats";

function makeStats(overrides: Partial<RoomStreamStats> = {}): RoomStreamStats {
  return {
    id: "guest-1",
    direction: "inbound",
    label: "接收画面",
    videoWidth: 640,
    videoHeight: 480,
    fps: 60,
    videoSourceFps: null,
    videoEncodedFps: null,
    encoderDropFps: null,
    videoBitrateKbps: 800,
    videoCodec: "VP9",
    encoderImpl: null,
    avgEncodeMs: null,
    nativeEmuFps: null,
    framesDropped: 0,
    videoPacketsLost: 0,
    qualityLimitation: null,
    audioState: "active",
    audioBitrateKbps: 128,
    audioCodec: "opus",
    audioChannels: 2,
    audioSampleRate: 48000,
    audioLevel: 0.2,
    audioPacketsLost: 0,
    rttMs: 12,
    jitterMs: 3,
    jitterBufferMs: 8,
    decodeMs: 1,
    hostEncodeMs: 2,
    streamLatencyMs: 17,
    connectionRoute: "p2p_direct",
    candidatePair: "srflx ↔ prflx (UDP)",
    ...overrides,
  };
}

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

it("displays direct, P2P hole-punching, and TURN relay connection routes clearly", () => {
  const { rerender } = render(
    <RoomStatsOverlay
      open
      title="联机串流监测"
      items={[makeStats({ connectionRoute: "lan_direct", candidatePair: "host ↔ host (UDP)" })]}
      emptyMessage="等待串流"
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const lanValue = screen.getByText("局域网直连");
  expect(lanValue.className).toContain("room-stats-highlight");
  expect(screen.getByText("host ↔ host (UDP)")).toBeTruthy();

  rerender(
    <RoomStatsOverlay
      open
      title="联机串流监测"
      items={[makeStats({ connectionRoute: "p2p_direct", candidatePair: "srflx ↔ prflx (UDP)" })]}
      emptyMessage="等待串流"
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const p2pValue = screen.getByText("P2P 打洞直连");
  expect(p2pValue.className).toContain("room-stats-highlight");

  rerender(
    <RoomStatsOverlay
      open
      title="联机串流监测"
      items={[makeStats({ connectionRoute: "relay", candidatePair: "relay/UDP ↔ srflx (UDP)" })]}
      emptyMessage="等待串流"
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const relayValue = screen.getByText("TURN 中转");
  expect(relayValue.className).toContain("room-stats-warn");
  expect(screen.getByText("relay/UDP ↔ srflx (UDP)")).toBeTruthy();
});

it("surfaces outbound capture vs encoded FPS and silent encoder frame drops even when qualityLimitation is none", () => {
  const { rerender } = render(
    <RoomStatsOverlay
      open
      title="房主推流监测"
      items={[
        makeStats({
          direction: "outbound",
          label: "2P · guest1",
          nativeEmuFps: 60,
          videoSourceFps: 60,
          videoEncodedFps: 31.5,
          encoderDropFps: 28.5,
          fps: 31.5,
          avgEncodeMs: 4.2,
          qualityLimitation: "none",
        }),
      ]}
      emptyMessage="暂无客机"
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByText("采集帧率")).toBeTruthy();
  const encodedFpsEl = screen.getByText("31.5 fps");
  expect(encodedFpsEl.className).toContain("room-stats-warn");
  const limitEl = screen.getByText("编码器丢帧（-28.5 fps）");
  expect(limitEl.className).toContain("room-stats-warn");

  rerender(
    <RoomStatsOverlay
      open
      title="房主推流监测"
      items={[
        makeStats({
          direction: "outbound",
          label: "2P · guest1",
          nativeEmuFps: 60,
          videoSourceFps: 60,
          videoEncodedFps: 59.8,
          encoderDropFps: 0,
          fps: 60,
          avgEncodeMs: 2.1,
          qualityLimitation: "none",
        }),
      ]}
      emptyMessage="暂无客机"
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const healthyFpsEl = screen.getByText("59.8 fps");
  expect(healthyFpsEl.className).not.toContain("room-stats-warn");
  expect(screen.getByText("无（满血）").className).not.toContain("room-stats-warn");

  rerender(
    <RoomStatsOverlay
      open
      title="房主推流监测"
      items={[
        makeStats({
          direction: "outbound",
          label: "2P · guest1",
          videoSourceFps: 60,
          videoEncodedFps: 45.0,
          encoderDropFps: 15.0,
          fps: 45.0,
          qualityLimitation: "bandwidth",
        }),
      ]}
      emptyMessage="暂无客机"
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const bwLimitEl = screen.getByText("带宽受限（-15.0 fps）");
  expect(bwLimitEl.className).toContain("room-stats-warn");
});

import { createRef } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { fitCanvasBounds, RemoteVideoSurface } from "./remote-video-canvas";

afterEach(() => {
  cleanup();
});

it("renders plain video without canvas overlay when pixelated is false", () => {
  const videoRef = createRef<HTMLVideoElement>();
  const { container } = render(
    <RemoteVideoSurface videoRef={videoRef} muted={false} pixelated={false} />,
  );
  const video = container.querySelector("video");
  expect(video).not.toBeNull();
  expect(video?.classList.contains("is-canvas-backed")).toBe(false);
  expect(container.querySelector("canvas")).toBeNull();
});

it("mirrors decoded video frames onto a pixelated canvas via requestVideoFrameCallback", () => {
  const drawImage = vi.fn();
  const fakeCtx = { imageSmoothingEnabled: true, drawImage };
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = vi.fn(() => fakeCtx) as unknown as typeof origGetContext;

  const callbacks: Array<() => void> = [];
  const cancelVfc = vi.fn();
  const videoRef = createRef<HTMLVideoElement>();
  try {
    const { container, unmount } = render(
      <RemoteVideoSurface videoRef={videoRef} muted pixelated />,
    );
    const video = container.querySelector("video") as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    };
    const canvas = container.querySelector("canvas");
    expect(video.classList.contains("is-canvas-backed")).toBe(true);
    expect(canvas?.classList.contains("remote-player-canvas")).toBe(true);
    unmount();

    // Re-render with requestVideoFrameCallback stubbed on prototype and live video dimensions.
    const proto = HTMLVideoElement.prototype as unknown as Record<string, unknown>;
    const origVfc = proto.requestVideoFrameCallback;
    const origCancel = proto.cancelVideoFrameCallback;
    const origW = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, "videoWidth");
    const origH = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, "videoHeight");
    Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", { configurable: true, get: () => 640 });
    Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", { configurable: true, get: () => 480 });
    proto.requestVideoFrameCallback = (cb: () => void) => {
      callbacks.push(cb);
      return callbacks.length;
    };
    proto.cancelVideoFrameCallback = cancelVfc;
    try {
      const rendered = render(<RemoteVideoSurface videoRef={videoRef} muted pixelated />);
      const activeCanvas = rendered.container.querySelector("canvas")!;
      expect(activeCanvas.width).toBe(640);
      expect(activeCanvas.height).toBe(480);
      expect(fakeCtx.imageSmoothingEnabled).toBe(false);
      expect(drawImage).toHaveBeenCalledWith(rendered.container.querySelector("video"), 0, 0, 640, 480);

      drawImage.mockClear();
      callbacks.shift()?.();
      expect(drawImage).toHaveBeenCalledTimes(1);

      rendered.unmount();
      expect(cancelVfc).toHaveBeenCalled();
    } finally {
      if (origVfc === undefined) { delete proto.requestVideoFrameCallback; }
      else { proto.requestVideoFrameCallback = origVfc; }
      if (origCancel === undefined) { delete proto.cancelVideoFrameCallback; }
      else { proto.cancelVideoFrameCallback = origCancel; }
      if (origW) { Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", origW); }
      if (origH) { Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", origH); }
    }
  } finally {
    HTMLCanvasElement.prototype.getContext = origGetContext;
  }
});

it("computes integer aspect-fitted canvas bounds without object-fit", () => {
  // 4:3 game inside 1280x668 stage -> height-limited: 891x668 centered horizontally
  expect(fitCanvasBounds(1280, 668, 640, 480)).toEqual({
    width: 891,
    height: 668,
    left: 194,
    top: 0,
  });
  // Non-square 512x448 NES stream with explicit 940/720 DAR -> 940x720 centered in 1280x720 stage
  expect(fitCanvasBounds(1280, 720, 512, 448, 940 / 720)).toEqual({
    width: 940,
    height: 720,
    left: 170,
    top: 0,
  });
  // Vertical 448x768 arcade stream with explicit 3:4 DAR -> 540x720 centered in 1280x720 stage
  expect(fitCanvasBounds(1280, 720, 448, 768, 3 / 4)).toEqual({
    width: 540,
    height: 720,
    left: 370,
    top: 0,
  });
  // 4:3 game inside portrait 600x900 stage -> width-limited: 600x450 centered vertically
  expect(fitCanvasBounds(600, 900, 640, 480)).toEqual({
    width: 600,
    height: 450,
    left: 0,
    top: 225,
  });
  expect(fitCanvasBounds(0, 668, 640, 480)).toBeNull();
});

import { createRef } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RemoteVideoSurface } from "./remote-video-canvas";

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

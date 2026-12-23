"use client";
import { useEffect, useRef, type RefObject } from "react";

type VideoFrameCallbackElement = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

type Props = {
  videoRef: RefObject<HTMLVideoElement | null>;
  muted: boolean;
  pixelated: boolean;
};

/**
 * Renders the remote WebRTC video stream. When `pixelated` is true, mirrors
 * decoded frames 1:1 onto a `<canvas>` with `image-rendering: pixelated` so
 * Chromium uses true nearest-neighbor scaling across all GPUs (Chromium's
 * `<video>` compositor ignores CSS `image-rendering: pixelated` on GPU/YUV
 * overlays and falls back to bilinear blur).
 */
export function RemoteVideoSurface({ videoRef, muted, pixelated }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  usePixelatedVideoCanvas(videoRef, canvasRef, pixelated);
  return (
    <>
      <video
        ref={videoRef}
        className={`remote-player-video${pixelated ? " is-canvas-backed" : ""}`}
        autoPlay
        playsInline
        muted={muted}
      />
      {pixelated ? (
        <canvas ref={canvasRef} className="remote-player-canvas" aria-hidden="true" />
      ) : null}
    </>
  );
}

function usePixelatedVideoCanvas(
  videoRef: RefObject<HTMLVideoElement | null>,
  canvasRef: RefObject<HTMLCanvasElement | null>,
  enabled: boolean,
) {
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const video = videoRef.current as VideoFrameCallbackElement | null;
    const canvas = canvasRef.current;
    if (!video || !canvas) {
      return;
    }
    const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
    if (!ctx) {
      return;
    }
    let active = true;
    let rafId = 0;
    let vfcId = 0;

    const paint = () => {
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (width > 0 && height > 0) {
        if (canvas.width !== width) { canvas.width = width; }
        if (canvas.height !== height) { canvas.height = height; }
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(video, 0, 0, width, height);
      }
    };

    const schedule = () => {
      if (!active) { return; }
      if (typeof video.requestVideoFrameCallback === "function") {
        vfcId = video.requestVideoFrameCallback(() => {
          if (!active) { return; }
          paint();
          schedule();
        });
      } else {
        rafId = window.requestAnimationFrame(() => {
          if (!active) { return; }
          paint();
          schedule();
        });
      }
    };

    paint();
    schedule();
    return () => {
      active = false;
      if (vfcId && typeof video.cancelVideoFrameCallback === "function") {
        video.cancelVideoFrameCallback(vfcId);
      }
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [videoRef, canvasRef, enabled]);
}

"use client";
import { useEffect, useRef, type RefObject } from "react";
import { createPixelatedVideoRenderer } from "./nearest-chroma-renderer";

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
 * decoded frames 1:1 onto a `<canvas>` with `image-rendering: pixelated` and
 * a zero-copy WebGL chroma-deconvolution shader (falling back to Canvas 2D
 * when WebGL is unavailable) so 1-2px saturated sprites keep their original
 * vividness without GPU->CPU VideoFrame readback overhead.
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
    const renderer = createPixelatedVideoRenderer(canvas);
    if (!renderer) {
      return;
    }
    let active = true;
    let rafId = 0;
    let vfcId = 0;

    const paint = () => {
      if (!active) { return; }
      renderer.paint(video);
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

    video.addEventListener("loadeddata", paint);
    paint();
    schedule();
    return () => {
      active = false;
      video.removeEventListener("loadeddata", paint);
      if (vfcId && typeof video.cancelVideoFrameCallback === "function") {
        video.cancelVideoFrameCallback(vfcId);
      }
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      renderer.dispose();
    };
  }, [videoRef, canvasRef, enabled]);
}

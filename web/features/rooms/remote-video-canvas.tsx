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
  displayAspect?: number | null;
  chromaAligned2x?: boolean | null;
};

/**
 * Computes exact integer CSS bounds to letterbox `contentW x contentH` (or an
 * explicit display aspect ratio `displayAspect` for non-square pixel streams
 * such as 512x448 NES displayed at 4:3) inside `stageW x stageH` without CSS
 * `object-fit: contain`.
 */
export function fitCanvasBounds(
  stageW: number,
  stageH: number,
  contentW: number,
  contentH: number,
  displayAspect?: number | null,
): { width: number; height: number; left: number; top: number } | null {
  if (![stageW, stageH, contentW, contentH].every((n) => Number.isFinite(n) && n > 0)) {
    return null;
  }
  const contentRatio =
    typeof displayAspect === "number" && Number.isFinite(displayAspect) && displayAspect > 0
      ? displayAspect
      : contentW / contentH;
  const stageRatio = stageW / stageH;
  const rawW = contentRatio >= stageRatio ? stageW : stageH * contentRatio;
  const rawH = contentRatio >= stageRatio ? stageW / contentRatio : stageH;
  const width = Math.max(1, Math.round(rawW));
  const height = Math.max(1, Math.round(rawH));
  return {
    width,
    height,
    left: Math.floor((stageW - width) / 2),
    top: Math.floor((stageH - height) / 2),
  };
}

/**
 * Renders the remote WebRTC video stream. When `pixelated` is true, mirrors
 * decoded frames 1:1 onto a `<canvas>` with `image-rendering: pixelated` and
 * a zero-copy WebGL chroma-deconvolution shader (falling back to Canvas 2D
 * when WebGL is unavailable) so 1-2px saturated sprites keep their original
 * sharpness and vividness.
 */
export function RemoteVideoSurface({ videoRef, muted, pixelated, displayAspect = null, chromaAligned2x = null }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  usePixelatedVideoCanvas(videoRef, canvasRef, pixelated, displayAspect, chromaAligned2x);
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
  displayAspect: number | null,
  chromaAligned2x: boolean | null,
) {
  const aspectRef = useRef<number | null>(displayAspect);
  const chromaRef = useRef<boolean | null>(chromaAligned2x);
  const repaintRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    aspectRef.current = displayAspect;
    chromaRef.current = chromaAligned2x;
    repaintRef.current?.();
  }, [displayAspect, chromaAligned2x]);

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
    let fittedDims = "";

    const syncLayout = () => {
      const stage = canvas.parentElement;
      const contentW = video.videoWidth || canvas.width;
      const contentH = video.videoHeight || canvas.height;
      if (!stage || contentW <= 0 || contentH <= 0) {
        return;
      }
      const bounds = fitCanvasBounds(stage.clientWidth, stage.clientHeight, contentW, contentH, aspectRef.current);
      if (!bounds) {
        return;
      }
      const key = `${bounds.width}x${bounds.height}@${bounds.left},${bounds.top}`;
      if (key === fittedDims) {
        return;
      }
      fittedDims = key;
      canvas.style.width = `${bounds.width}px`;
      canvas.style.height = `${bounds.height}px`;
      canvas.style.left = `${bounds.left}px`;
      canvas.style.top = `${bounds.top}px`;
    };

    const paint = () => {
      if (!active) { return; }
      renderer.paint(video, chromaRef.current);
      syncLayout();
    };
    repaintRef.current = paint;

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

    const stage = canvas.parentElement;
    const observer = stage && typeof ResizeObserver === "function"
      ? new ResizeObserver(syncLayout)
      : null;
    observer?.observe(stage!);
    window.addEventListener("resize", syncLayout);
    video.addEventListener("loadeddata", paint);
    video.addEventListener("resize", syncLayout);
    paint();
    schedule();
    return () => {
      active = false;
      repaintRef.current = null;
      observer?.disconnect();
      window.removeEventListener("resize", syncLayout);
      video.removeEventListener("loadeddata", paint);
      video.removeEventListener("resize", syncLayout);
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

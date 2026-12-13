import {describe, expect, it} from "vitest";
import {
  appendFrameSample,
  describeAudioState,
  fpsChartCeiling,
  fpsMinimum,
  samplePlayerDebugMetrics,
  windowedFps,
} from "./player-debug";
import { buildChartGeometry } from "./player-debug-charts";
import { formatFps } from "./player-debug-panel";
import type {PlayerRuntimeV1, RuntimeAudioDiagnosticsSnapshotV1} from "./runtime/contract";

function runtime(frame: number | (() => number)): PlayerRuntimeV1 {
  return {getFrameCount: typeof frame === "function" ? frame : () => frame} as PlayerRuntimeV1;
}

describe("samplePlayerDebugMetrics", () => {
  it("calculates the emulated frame rate from consecutive core frame counters", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 240;
    const first = samplePlayerDebugMetrics(runtime(120), canvas, null, 1_000, { width: 1440, height: 900, devicePixelRatio: 2 });
    const second = samplePlayerDebugMetrics(runtime(180), canvas, first.sample, 2_000, { width: 1440, height: 900, devicePixelRatio: 2 });

    expect(first.metrics.fps).toBeNull();
    expect(second.metrics).toMatchObject({ fps: 60, frameCount: 180, canvasWidth: 320, canvasHeight: 240, viewportWidth: 1440, viewportHeight: 900, devicePixelRatio: 2 });
  });

  it("reports zero FPS while paused and contains unsupported runtime values", () => {
    const previous = { frameCount: 55, sampledAtMs: 1_000 };
    const paused = samplePlayerDebugMetrics(runtime(55), null, previous, 2_250, { width: 800.4, height: 599.6, devicePixelRatio: 1 });
    const unavailable = samplePlayerDebugMetrics(runtime(() => { throw new Error("not ready"); }), null, null, 3_000, { width: 800, height: 600, devicePixelRatio: 1 });

    expect(paused.metrics).toMatchObject({ fps: 0, frameCount: 55, canvasWidth: null, canvasHeight: null, viewportWidth: 800, viewportHeight: 600 });
    expect(unavailable.metrics.frameCount).toBeNull();
    expect(unavailable.metrics.fps).toBeNull();
    expect(formatFps(null)).toBe("采样中…");
    expect(formatFps(unavailable.metrics)).toBe("不可用");
    expect(formatFps({ ...unavailable.metrics, frameCount: 10 })).toBe("采样中…");
    expect(formatFps(paused.metrics)).toBe("0.0 FPS");
  });

  it("prefers logical canvas dataset dimensions over frozen OffscreenCanvas placeholder attributes", () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    canvas.dataset.logicalWidth = "800";
    canvas.dataset.logicalHeight = "600";
    const measured = samplePlayerDebugMetrics(runtime(60), canvas, null, 1_000, { width: 1280, height: 800, devicePixelRatio: 1 });
    expect(measured.metrics).toMatchObject({ canvasWidth: 800, canvasHeight: 600 });

    canvas.dataset.logicalWidth = "0";
    canvas.dataset.logicalHeight = "NaN";
    const fallback = samplePlayerDebugMetrics(runtime(60), canvas, null, 2_000, { width: 1280, height: 800, devicePixelRatio: 1 });
    expect(fallback.metrics).toMatchObject({ canvasWidth: 1280, canvasHeight: 720 });
  });

  it("smooths 250ms FPS samples across a 1s sliding window and computes chart headroom", () => {
    let samples = appendFrameSample([], { frameCount: 100, sampledAtMs: 0 });
    samples = appendFrameSample(samples, { frameCount: 115, sampledAtMs: 250 });
    samples = appendFrameSample(samples, { frameCount: 130, sampledAtMs: 500 });
    samples = appendFrameSample(samples, { frameCount: 145, sampledAtMs: 750 });
    samples = appendFrameSample(samples, { frameCount: 160, sampledAtMs: 1000 });
    expect(windowedFps(samples)).toBe(60);

    // Resets cleanly if frame counter restarts backwards.
    const reset = appendFrameSample(samples, { frameCount: 5, sampledAtMs: 1250 });
    expect(reset).toHaveLength(1);
    expect(windowedFps(reset)).toBeNull();

    expect(fpsChartCeiling([58, 60, null])).toBe(65);
    expect(fpsChartCeiling([58, 70.4])).toBe(80);
    expect(fpsMinimum([60, null, 54.2, 59.8])).toBe(54.2);
  });

  it("breaks SVG chart paths cleanly across null gaps", () => {
    const geometry = buildChartGeometry([60, 58, null, 55, 60], 0, 65, 5);
    expect(geometry.linePath.match(/M/g)).toHaveLength(2);
    expect(geometry.areaPath.match(/Z/g)).toHaveLength(2);
    expect(geometry.lastPoint).not.toBeNull();
  });

  it("formats Web Audio diagnostics across running, muted, suspended, clipping and unavailable states", () => {
    const base: RuntimeAudioDiagnosticsSnapshotV1 = {
      observable: true,
      state: "running",
      sampleRate: 48000,
      channelCount: 2,
      activeContexts: 1,
      rms: 0.125,
      peak: 0.25,
      db: -18.1,
      clipping: false,
      latencyMs: 11.6,
    };
    expect(describeAudioState(null, 1, true)).toMatchObject({ label: "不可用", tone: "muted" });
    expect(describeAudioState({ ...base, state: "UNINITIALIZED" }, 1, true)).toMatchObject({ label: "未激活", tone: "muted" });
    expect(describeAudioState({ ...base, state: "suspended" }, 1, true)).toMatchObject({ label: "待解锁", tone: "warn", levelText: "已挂起" });
    expect(describeAudioState(base, 1, true)).toEqual({
      label: "运行中",
      tone: "good",
      levelText: "-18.1 dB",
      detail: "48 kHz · 立体声 · 音量 100% · 12 ms",
    });
    expect(describeAudioState(base, 0, true)).toMatchObject({ label: "已静音", tone: "muted" });
    expect(describeAudioState({ ...base, clipping: true, db: -0.2 }, 1, true)).toMatchObject({ label: "削波", tone: "bad" });
    expect(describeAudioState({ ...base, db: -90 }, 1, false)).toMatchObject({ levelText: "静音", detail: "48 kHz · 立体声 · 12 ms" });
  });
});

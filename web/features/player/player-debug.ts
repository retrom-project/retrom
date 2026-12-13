import type {
  PlayerRuntimeV1,
  RuntimeAudioDiagnosticsSnapshotV1,
} from "./runtime/contract";

export const DEBUG_HISTORY_CAPACITY = 60;
export const DEBUG_SAMPLE_INTERVAL_MS = 250;
export const FPS_WINDOW_MS = 1_000;
export const AUDIO_DB_FLOOR = -60;

export type PlayerDebugSample = {
  frameCount: number | null;
  sampledAtMs: number;
};

export type PlayerDebugMetrics = {
  fps: number | null;
  frameCount: number | null;
  canvasWidth: number | null;
  canvasHeight: number | null;
  viewportWidth: number;
  viewportHeight: number;
  devicePixelRatio: number;
};

export type AudioChartPoint = {
  db: number | null;
  clipping: boolean;
};

export type DebugTone = "good" | "warn" | "bad" | "muted";

export type AudioStatusSummary = {
  label: string;
  tone: DebugTone;
  levelText: string;
  detail: string;
};

function boundedRuntimeNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function positiveDimension(value: unknown) {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) && number > 0 ? Math.round(number) : null;
}

function readFrameCount(runtime: PlayerRuntimeV1 | null) {
  try {
    return boundedRuntimeNumber(runtime?.getFrameCount());
  } catch {
    return null;
  }
}

function sampledFPS(previous: PlayerDebugSample | null, frameCount: number | null, sampledAtMs: number) {
  if (!previous || previous.frameCount === null || frameCount === null) {
    return null;
  }
  const elapsedMs = sampledAtMs - previous.sampledAtMs;
  const frameDelta = frameCount - previous.frameCount;
  if (elapsedMs <= 0 || frameDelta < 0) {
    return null;
  }
  const value = (frameDelta * 1_000) / elapsedMs;
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}

export function appendFrameSample(
  samples: readonly PlayerDebugSample[],
  next: PlayerDebugSample,
  windowMs = FPS_WINDOW_MS,
): PlayerDebugSample[] {
  if (next.frameCount === null) {
    return [next];
  }
  const latest = samples.at(-1);
  if (latest && (latest.frameCount === null || next.frameCount < latest.frameCount || next.sampledAtMs < latest.sampledAtMs)) {
    return [next];
  }
  const cutoff = next.sampledAtMs - windowMs - DEBUG_SAMPLE_INTERVAL_MS * 2;
  const retained = samples.filter((entry) => entry.frameCount !== null && entry.sampledAtMs >= cutoff);
  return [...retained, next];
}

export function windowedFps(
  samples: readonly PlayerDebugSample[],
  windowMs = FPS_WINDOW_MS,
): number | null {
  const latest = samples.at(-1);
  if (!latest || latest.frameCount === null || samples.length < 2) {
    return null;
  }
  const targetStart = latest.sampledAtMs - windowMs;
  let anchor: PlayerDebugSample | null = null;
  for (const sample of samples) {
    if (sample === latest || sample.frameCount === null) {
      continue;
    }
    anchor = sample;
    if (sample.sampledAtMs >= targetStart) {
      break;
    }
  }
  return sampledFPS(anchor, latest.frameCount, latest.sampledAtMs);
}

export function pushSeriesPoint<T>(
  series: readonly T[],
  value: T,
  capacity = DEBUG_HISTORY_CAPACITY,
): T[] {
  if (series.length < capacity) {
    return [...series, value];
  }
  return [...series.slice(series.length - capacity + 1), value];
}

export function fpsChartCeiling(series: readonly (number | null)[]): number {
  let peak = 60;
  for (const value of series) {
    if (typeof value === "number" && Number.isFinite(value) && value > peak) {
      peak = value;
    }
  }
  if (peak <= 60) {
    return 65;
  }
  return Math.max(65, Math.ceil((peak + 3) / 10) * 10);
}

export function fpsMinimum(series: readonly (number | null)[]): number | null {
  let lowest: number | null = null;
  for (const value of series) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      continue;
    }
    if (lowest === null || value < lowest) {
      lowest = value;
    }
  }
  return lowest;
}

export function fpsTone(fps: number | null, paused: boolean): DebugTone {
  if (paused || fps === null) {
    return "muted";
  }
  if (fps >= 55) {
    return "good";
  }
  if (fps >= 30) {
    return "warn";
  }
  return "bad";
}

export function clampAudioDb(db: number | null): number | null {
  if (typeof db !== "number" || !Number.isFinite(db)) {
    return null;
  }
  return Math.max(AUDIO_DB_FLOOR, Math.min(0, db));
}

export function describeAudioState(
  snapshot: RuntimeAudioDiagnosticsSnapshotV1 | null,
  volume: number,
  supportsVolume: boolean,
): AudioStatusSummary {
  if (!snapshot || !snapshot.observable) {
    return { label: "不可用", tone: "muted", levelText: "—", detail: "当前核心未提供音频观测" };
  }
  if (snapshot.state === "UNINITIALIZED") {
    return { label: "未激活", tone: "muted", levelText: "—", detail: "等待游戏初始化音频输出" };
  }
  if (snapshot.state === "suspended") {
    return { label: "待解锁", tone: "warn", levelText: "已挂起", detail: "点击画布或按键解锁浏览器音频" };
  }
  if (snapshot.state === "interrupted") {
    return { label: "已中断", tone: "warn", levelText: "中断", detail: "音频输出被系统暂时中断" };
  }
  if (snapshot.state === "closed") {
    return { label: "已关闭", tone: "muted", levelText: "—", detail: "音频上下文已关闭" };
  }
  const muted = supportsVolume && volume <= 0;
  const tone: DebugTone = muted ? "muted" : snapshot.clipping ? "bad" : "good";
  const label = muted ? "已静音" : snapshot.clipping ? "削波" : "运行中";
  const levelText = formatAudioDb(snapshot.db);
  return {
    label,
    tone,
    levelText,
    detail: formatAudioDetail(snapshot, volume, supportsVolume),
  };
}

function formatAudioDb(db: number | null): string {
  if (typeof db !== "number" || !Number.isFinite(db)) {
    return "—";
  }
  if (db <= AUDIO_DB_FLOOR) {
    return "静音";
  }
  return `${db.toFixed(1)} dB`;
}

function formatAudioDetail(
  snapshot: RuntimeAudioDiagnosticsSnapshotV1,
  volume: number,
  supportsVolume: boolean,
): string {
  const parts: string[] = [];
  if (snapshot.sampleRate) {
    const khz = snapshot.sampleRate / 1_000;
    parts.push(`${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`);
  }
  if (snapshot.channelCount) {
    parts.push(snapshot.channelCount === 2 ? "立体声" : snapshot.channelCount === 1 ? "单声道" : `${snapshot.channelCount}ch`);
  }
  if (supportsVolume) {
    parts.push(volume <= 0 ? "音量 0%" : `音量 ${Math.round(volume * 100)}%`);
  }
  if (snapshot.latencyMs !== null) {
    parts.push(`${snapshot.latencyMs.toFixed(0)} ms`);
  }
  return parts.length > 0 ? parts.join(" · ") : "Web Audio 运行中";
}

export function samplePlayerDebugMetrics(
  runtime: PlayerRuntimeV1 | null,
  canvas: HTMLCanvasElement | null,
  previous: PlayerDebugSample | null,
  sampledAtMs: number,
  viewport: { width: number; height: number; devicePixelRatio: number },
  frameWindow?: readonly PlayerDebugSample[],
): { metrics: PlayerDebugMetrics; sample: PlayerDebugSample; samples: PlayerDebugSample[] } {
  const frameCount = readFrameCount(runtime);
  const sample: PlayerDebugSample = { frameCount, sampledAtMs };
  const samples = frameWindow
    ? appendFrameSample(frameWindow, sample)
    : previous
      ? [previous, sample]
      : [sample];
  const fps = frameWindow ? windowedFps(samples) : sampledFPS(previous, frameCount, sampledAtMs);
  const width = positiveDimension(canvas?.dataset?.logicalWidth) ?? positiveDimension(canvas?.width);
  const height = positiveDimension(canvas?.dataset?.logicalHeight) ?? positiveDimension(canvas?.height);
  return {
    metrics: {
      fps,
      frameCount,
      canvasWidth: width,
      canvasHeight: height,
      viewportWidth: Math.max(0, Math.round(viewport.width)),
      viewportHeight: Math.max(0, Math.round(viewport.height)),
      devicePixelRatio: Math.max(0, viewport.devicePixelRatio),
    },
    sample,
    samples,
  };
}

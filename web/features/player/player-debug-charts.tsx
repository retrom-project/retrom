"use client";

import { useId } from "react";
import type { RuntimeAudioDiagnosticsSnapshotV1 } from "./runtime/contract";
import {
  AUDIO_DB_FLOOR,
  DEBUG_HISTORY_CAPACITY,
  clampAudioDb,
  describeAudioState,
  fpsChartCeiling,
  fpsMinimum,
  fpsTone,
  type AudioChartPoint,
} from "./player-debug";

const CHART_WIDTH = 264;
const CHART_HEIGHT = 68;
const PLOT_LEFT = 24;
const PLOT_RIGHT = 260;
const PLOT_TOP = 6;
const PLOT_BOTTOM = 62;

type ChartGeometry = {
  linePath: string;
  areaPath: string;
  lastPoint: { x: number; y: number } | null;
};

export function buildChartGeometry(
  values: readonly (number | null)[],
  min: number,
  max: number,
  capacity = DEBUG_HISTORY_CAPACITY,
): ChartGeometry {
  const span = Math.max(1e-6, max - min);
  const plotWidth = PLOT_RIGHT - PLOT_LEFT;
  const plotHeight = PLOT_BOTTOM - PLOT_TOP;
  const stepX = capacity > 1 ? plotWidth / (capacity - 1) : plotWidth;
  const startSlot = Math.max(0, capacity - values.length);

  const lineParts: string[] = [];
  const areaParts: string[] = [];
  let segment: Array<{ x: number; y: number }> = [];
  let lastPoint: { x: number; y: number } | null = null;

  const flush = () => {
    if (segment.length === 0) {
      return;
    }
    const coords = segment.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`);
    if (segment.length === 1) {
      const only = segment[0];
      lineParts.push(`M${(only.x - 1).toFixed(1)},${only.y.toFixed(1)} L${only.x.toFixed(1)},${only.y.toFixed(1)}`);
    } else {
      lineParts.push(`M${coords.join(" L")}`);
      const first = segment[0];
      const last = segment[segment.length - 1];
      areaParts.push(`M${first.x.toFixed(1)},${PLOT_BOTTOM} L${coords.join(" L")} L${last.x.toFixed(1)},${PLOT_BOTTOM} Z`);
    }
    segment = [];
  };

  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      flush();
      continue;
    }
    const clamped = Math.max(min, Math.min(max, value));
    const ratio = (clamped - min) / span;
    const x = PLOT_LEFT + (startSlot + index) * stepX;
    const y = PLOT_BOTTOM - ratio * plotHeight;
    const point = { x, y };
    segment.push(point);
    lastPoint = point;
  }
  flush();

  return {
    linePath: lineParts.join(" "),
    areaPath: areaParts.join(" "),
    lastPoint,
  };
}

function mapY(value: number, min: number, max: number): number {
  const ratio = (Math.max(min, Math.min(max, value)) - min) / Math.max(1e-6, max - min);
  return PLOT_BOTTOM - ratio * (PLOT_BOTTOM - PLOT_TOP);
}

export function FpsSparklineChart({
  series,
  currentFps,
  paused,
  supported,
}: {
  series: readonly (number | null)[];
  currentFps: number | null;
  paused: boolean;
  supported: boolean;
}) {
  const gradientId = useId();
  const ceiling = fpsChartCeiling(series);
  const lowest = fpsMinimum(series);
  const tone = fpsTone(currentFps, paused);
  const geometry = buildChartGeometry(series, 0, ceiling);
  const y60 = mapY(60, 0, ceiling);
  const y30 = mapY(30, 0, ceiling);
  const headline = !supported
    ? "不可用"
    : paused
      ? "已暂停"
      : typeof currentFps === "number"
        ? `${currentFps.toFixed(1)} FPS`
        : "采样中…";

  return (
    <div className="player-debug-chart-card" data-tone={tone}>
      <div className="player-debug-chart-head">
        <span className="player-debug-chart-label">画面帧率</span>
        <div className="player-debug-chart-values">
          {lowest !== null && supported ? (
            <span className="player-debug-chart-sub">最低 {lowest.toFixed(1)}</span>
          ) : null}
          <strong className={`player-debug-metric-value is-${tone}`}>{headline}</strong>
        </div>
      </div>
      <div className="player-debug-chart-stage">
        <svg
          className={`player-debug-svg is-${tone}`}
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          role="img"
          aria-label={`帧率曲线，当前 ${headline}`}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <line className="player-debug-grid is-ref" x1={PLOT_LEFT} y1={y60} x2={PLOT_RIGHT} y2={y60} />
          <line className="player-debug-grid" x1={PLOT_LEFT} y1={y30} x2={PLOT_RIGHT} y2={y30} />
          <line className="player-debug-grid is-base" x1={PLOT_LEFT} y1={PLOT_BOTTOM} x2={PLOT_RIGHT} y2={PLOT_BOTTOM} />
          <text className="player-debug-axis" x="20" y={y60 + 3}>60</text>
          <text className="player-debug-axis" x="20" y={y30 + 3}>30</text>
          <text className="player-debug-axis" x="20" y={PLOT_BOTTOM + 2}>0</text>
          {geometry.areaPath ? <path className="player-debug-area" d={geometry.areaPath} fill={`url(#${gradientId})`} /> : null}
          {geometry.linePath ? <path className="player-debug-line" d={geometry.linePath} /> : null}
          {geometry.lastPoint ? <circle className="player-debug-dot" cx={geometry.lastPoint.x} cy={geometry.lastPoint.y} r="2.6" /> : null}
        </svg>
        {!supported ? <span className="player-debug-chart-overlay">核心未提供帧计数</span> : null}
      </div>
    </div>
  );
}

export function AudioLevelChart({
  series,
  snapshot,
  volume,
  supportsVolume,
}: {
  series: readonly AudioChartPoint[];
  snapshot: RuntimeAudioDiagnosticsSnapshotV1 | null;
  volume: number;
  supportsVolume: boolean;
}) {
  const gradientId = useId();
  const status = describeAudioState(snapshot, volume, supportsVolume);
  const values = series.map((point) => clampAudioDb(point.db));
  const geometry = buildChartGeometry(values, AUDIO_DB_FLOOR, 0);
  const yRefHigh = mapY(-6, AUDIO_DB_FLOOR, 0);
  const yRefMid = mapY(-30, AUDIO_DB_FLOOR, 0);
  const strokeTone = status.tone === "bad" ? "bad" : status.tone === "muted" ? "muted" : "audio";

  return (
    <div className="player-debug-chart-card" data-tone={strokeTone}>
      <div className="player-debug-chart-head">
        <span className="player-debug-chart-label">音频输出</span>
        <div className="player-debug-chart-values">
          <span className={`player-debug-pill is-${status.tone}`}>{status.label}</span>
          <strong className={`player-debug-metric-value is-${strokeTone}`}>{status.levelText}</strong>
        </div>
      </div>
      <div className="player-debug-chart-stage">
        <svg
          className={`player-debug-svg is-${strokeTone}`}
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          role="img"
          aria-label={`音频电平曲线，状态 ${status.label}，电平 ${status.levelText}`}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.3" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <line className="player-debug-grid is-ref" x1={PLOT_LEFT} y1={yRefHigh} x2={PLOT_RIGHT} y2={yRefHigh} />
          <line className="player-debug-grid" x1={PLOT_LEFT} y1={yRefMid} x2={PLOT_RIGHT} y2={yRefMid} />
          <line className="player-debug-grid is-base" x1={PLOT_LEFT} y1={PLOT_BOTTOM} x2={PLOT_RIGHT} y2={PLOT_BOTTOM} />
          <text className="player-debug-axis" x="20" y={yRefHigh + 3}>-6</text>
          <text className="player-debug-axis" x="20" y={yRefMid + 3}>-30</text>
          <text className="player-debug-axis" x="20" y={PLOT_BOTTOM + 2}>-60</text>
          {geometry.areaPath ? <path className="player-debug-area" d={geometry.areaPath} fill={`url(#${gradientId})`} /> : null}
          {geometry.linePath ? <path className="player-debug-line" d={geometry.linePath} /> : null}
          {geometry.lastPoint ? <circle className="player-debug-dot" cx={geometry.lastPoint.x} cy={geometry.lastPoint.y} r="2.6" /> : null}
        </svg>
      </div>
      <p className="player-debug-chart-meta">{status.detail}</p>
    </div>
  );
}

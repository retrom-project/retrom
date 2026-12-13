"use client";

import { useId, type ReactNode } from "react";
import type {
  RuntimeAudioDiagnosticsSnapshotV1,
  RuntimeNetworkDiagnosticsSnapshotV1,
} from "./runtime/contract";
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
import {
  describeNetworkState,
  formatCompactRateAxis,
  networkChartCeiling,
} from "./player-network-debug";

const CHART_WIDTH = 264;
const CHART_HEIGHT = 56;
const PLOT_LEFT = 30;
const PLOT_RIGHT = 260;
const PLOT_TOP = 5;
const PLOT_BOTTOM = 50;

type ChartGeometry = {
  linePath: string;
  areaPath: string;
  lastPoint: { x: number; y: number } | null;
};

type GridReference = {
  y: number;
  label: string;
  emphasis?: "ref" | "mid" | "base";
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

function DebugSparklineCard({
  label,
  tone,
  headerValues,
  ariaLabel,
  geometry,
  references,
  overlay,
  meta,
}: {
  label: string;
  tone: string;
  headerValues: ReactNode;
  ariaLabel: string;
  geometry: ChartGeometry;
  references: readonly GridReference[];
  overlay?: string | null;
  meta?: string | null;
}) {
  const gradientId = useId();

  return (
    <div className="player-debug-chart-card" data-tone={tone}>
      <div className="player-debug-chart-head">
        <span className="player-debug-chart-label">{label}</span>
        <div className="player-debug-chart-values">{headerValues}</div>
      </div>
      <div className="player-debug-chart-stage">
        <svg
          className={`player-debug-svg is-${tone}`}
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          role="img"
          aria-label={ariaLabel}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.3" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          {references.map((ref) => (
            <g key={`${ref.label}-${ref.y.toFixed(1)}`}>
              <line
                className={ref.emphasis === "ref" ? "player-debug-grid is-ref" : ref.emphasis === "base" ? "player-debug-grid is-base" : "player-debug-grid"}
                x1={PLOT_LEFT}
                y1={ref.y}
                x2={PLOT_RIGHT}
                y2={ref.y}
              />
              <text className="player-debug-axis" x="26" y={ref.y + (ref.emphasis === "base" ? 2 : 3)}>
                {ref.label}
              </text>
            </g>
          ))}
          {geometry.areaPath ? <path className="player-debug-area" d={geometry.areaPath} fill={`url(#${gradientId})`} /> : null}
          {geometry.linePath ? <path className="player-debug-line" d={geometry.linePath} /> : null}
          {geometry.lastPoint ? <circle className="player-debug-dot" cx={geometry.lastPoint.x} cy={geometry.lastPoint.y} r="2.6" /> : null}
        </svg>
        {overlay ? <span className="player-debug-chart-overlay">{overlay}</span> : null}
      </div>
      {meta ? <p className="player-debug-chart-meta" title={meta}>{meta}</p> : null}
    </div>
  );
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
  const ceiling = fpsChartCeiling(series);
  const lowest = fpsMinimum(series);
  const tone = fpsTone(currentFps, paused);
  const geometry = buildChartGeometry(series, 0, ceiling);
  const headline = !supported
    ? "不可用"
    : paused
      ? "已暂停"
      : typeof currentFps === "number"
        ? `${currentFps.toFixed(1)} FPS`
        : "采样中…";

  return (
    <DebugSparklineCard
      label="画面帧率"
      tone={tone}
      headerValues={
        <>
          {lowest !== null && supported ? (
            <span className="player-debug-chart-sub">最低 {lowest.toFixed(1)}</span>
          ) : null}
          <strong className={`player-debug-metric-value is-${tone}`}>{headline}</strong>
        </>
      }
      ariaLabel={`帧率曲线，当前 ${headline}`}
      geometry={geometry}
      references={[
        { y: mapY(60, 0, ceiling), label: "60", emphasis: "ref" },
        { y: mapY(30, 0, ceiling), label: "30", emphasis: "mid" },
        { y: PLOT_BOTTOM, label: "0", emphasis: "base" },
      ]}
      overlay={!supported ? "核心未提供帧计数" : null}
    />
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
  const status = describeAudioState(snapshot, volume, supportsVolume);
  const values = series.map((point) => clampAudioDb(point.db));
  const geometry = buildChartGeometry(values, AUDIO_DB_FLOOR, 0);
  const strokeTone = status.tone === "bad" ? "bad" : status.tone === "muted" ? "muted" : "audio";

  return (
    <DebugSparklineCard
      label="音频输出"
      tone={strokeTone}
      headerValues={
        <>
          <span className={`player-debug-pill is-${status.tone}`}>{status.label}</span>
          <strong className={`player-debug-metric-value is-${strokeTone}`}>{status.levelText}</strong>
        </>
      }
      ariaLabel={`音频电平曲线，状态 ${status.label}，电平 ${status.levelText}`}
      geometry={geometry}
      references={[
        { y: mapY(-6, AUDIO_DB_FLOOR, 0), label: "-6", emphasis: "ref" },
        { y: mapY(-30, AUDIO_DB_FLOOR, 0), label: "-30", emphasis: "mid" },
        { y: PLOT_BOTTOM, label: "-60", emphasis: "base" },
      ]}
      meta={status.detail}
    />
  );
}

export function NetworkThroughputChart({
  series,
  snapshot,
  rateBps,
}: {
  series: readonly (number | null)[];
  snapshot: RuntimeNetworkDiagnosticsSnapshotV1 | null;
  rateBps: number | null;
}) {
  const status = describeNetworkState(snapshot, rateBps);
  const ceiling = networkChartCeiling(series);
  const geometry = buildChartGeometry(series, 0, ceiling);

  return (
    <DebugSparklineCard
      label="网络流量"
      tone={status.strokeTone}
      headerValues={
        <>
          <span className={`player-debug-pill is-${status.tone}`}>{status.label}</span>
          <strong className={`player-debug-metric-value is-${status.strokeTone}`}>{status.rateText}</strong>
        </>
      }
      ariaLabel={`网络速率曲线，状态 ${status.label}，当前 ${status.rateText}`}
      geometry={geometry}
      references={[
        { y: mapY(ceiling, 0, ceiling), label: formatCompactRateAxis(ceiling), emphasis: "ref" },
        { y: mapY(ceiling / 2, 0, ceiling), label: formatCompactRateAxis(ceiling / 2), emphasis: "mid" },
        { y: PLOT_BOTTOM, label: "0", emphasis: "base" },
      ]}
      meta={status.detail}
    />
  );
}

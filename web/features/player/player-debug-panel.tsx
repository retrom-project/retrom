"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type {
  LaunchEnvelopeV1,
  PlayerRuntimeV1,
  RuntimeAudioDiagnosticsSnapshotV1,
  RuntimeAudioDiagnosticsV1,
  RuntimeNetworkDiagnosticsSnapshotV1,
  RuntimeNetworkDiagnosticsV1,
  RuntimeStateV1,
} from "./runtime/contract";
import {
  DEBUG_SAMPLE_INTERVAL_MS,
  pushSeriesPoint,
  samplePlayerDebugMetrics,
  type AudioChartPoint,
  type PlayerDebugMetrics,
  type PlayerDebugSample,
} from "./player-debug";
import {
  appendNetworkSample,
  mergeNetworkSnapshots,
  windowedNetworkRate,
  type NetworkRateSample,
  type PlayerHostNetworkTracker,
} from "./player-network-debug";
import { AudioLevelChart, FpsSparklineChart, NetworkThroughputChart } from "./player-debug-charts";
import { PlayerInputDebug } from "./player-input-debug";

type DebugTelemetryState = {
  metrics: PlayerDebugMetrics | null;
  fpsSeries: Array<number | null>;
  audio: RuntimeAudioDiagnosticsSnapshotV1 | null;
  audioSeries: AudioChartPoint[];
  network: RuntimeNetworkDiagnosticsSnapshotV1 | null;
  networkRateBps: number | null;
  networkSeries: Array<number | null>;
};

const EMPTY_TELEMETRY: DebugTelemetryState = {
  metrics: null,
  fpsSeries: [],
  audio: null,
  audioSeries: [],
  network: null,
  networkRateBps: null,
  networkSeries: [],
};

function startAudioSession(runtime: PlayerRuntimeV1 | null, ready: boolean): RuntimeAudioDiagnosticsV1 | null {
  if (!ready || !runtime?.startAudioDiagnostics) {
    return null;
  }
  try {
    return runtime.startAudioDiagnostics();
  } catch {
    return null;
  }
}

function startNetworkSession(runtime: PlayerRuntimeV1 | null, ready: boolean): RuntimeNetworkDiagnosticsV1 | null {
  if (!ready || !runtime?.startNetworkDiagnostics) {
    return null;
  }
  try {
    return runtime.startNetworkDiagnostics();
  } catch {
    return null;
  }
}

function readNetworkSnapshot(session: RuntimeNetworkDiagnosticsV1 | null): RuntimeNetworkDiagnosticsSnapshotV1 | null {
  if (!session) {
    return null;
  }
  try {
    return session.read();
  } catch {
    return null;
  }
}

function sampleCombinedNetwork(
  networkSession: RuntimeNetworkDiagnosticsV1 | null,
  hostNetwork: RefObject<PlayerHostNetworkTracker | null> | null,
  waiting: boolean,
): { snapshot: RuntimeNetworkDiagnosticsSnapshotV1; providerObservable: boolean } {
  const tracker = hostNetwork?.current ?? null;
  const hostSnapshot = tracker?.readHost() ?? null;
  const providerSnapshot = networkSession
    ? readNetworkSnapshot(networkSession)
    : (tracker?.readFallbackContentIO() ?? null);
  return {
    snapshot: mergeNetworkSnapshots(hostSnapshot, providerSnapshot, waiting),
    providerObservable: Boolean(providerSnapshot?.observable),
  };
}

function readCanvas(runtime: PlayerRuntimeV1 | null): HTMLCanvasElement | null {
  try {
    return runtime?.getCanvas() ?? null;
  } catch {
    return null;
  }
}

function readAudioSnapshot(session: RuntimeAudioDiagnosticsV1 | null): RuntimeAudioDiagnosticsSnapshotV1 | null {
  if (!session) {
    return null;
  }
  try {
    return session.read();
  } catch {
    return null;
  }
}

function toAudioChartPoint(snapshot: RuntimeAudioDiagnosticsSnapshotV1 | null): AudioChartPoint {
  if (snapshot && snapshot.observable && snapshot.state === "running") {
    return { db: snapshot.db, clipping: snapshot.clipping };
  }
  return { db: null, clipping: false };
}

function usePlayerDebugTelemetry(
  open: boolean,
  ready: boolean,
  paused: boolean,
  runtime: RefObject<PlayerRuntimeV1 | null>,
  hostNetwork: RefObject<PlayerHostNetworkTracker | null> | null,
  networkWaiting: boolean,
): DebugTelemetryState {
  const pausedRef = useRef(paused);
  const waitingRef = useRef(networkWaiting);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  useEffect(() => {
    waitingRef.current = networkWaiting;
  }, [networkWaiting]);

  const [telemetry, setTelemetry] = useState<DebugTelemetryState>(EMPTY_TELEMETRY);

  useEffect(() => {
    if (!open) {
      return;
    }
    const audioSession = startAudioSession(runtime.current, ready);
    const networkSession = startNetworkSession(runtime.current, ready);
    let previous: PlayerDebugSample | null = null;
    let frameWindow: PlayerDebugSample[] = [];
    let fpsSeries: Array<number | null> = [];
    let audioSeries: AudioChartPoint[] = [];
    let networkWindow: NetworkRateSample[] = [];
    let networkSeries: Array<number | null> = [];
    let hadProviderNetwork = false;

    const sample = () => {
      if (document.hidden) {
        return;
      }
      const now = performance.now();
      const instance = runtime.current;
      const isPaused = pausedRef.current;
      const next = samplePlayerDebugMetrics(
        instance,
        readCanvas(instance),
        previous,
        now,
        { width: innerWidth, height: innerHeight, devicePixelRatio },
        isPaused ? undefined : frameWindow,
      );
      previous = isPaused ? null : next.sample;
      frameWindow = isPaused ? [] : next.samples;

      const audio = readAudioSnapshot(audioSession);
      const fpsPoint = isPaused ? null : next.metrics.fps;
      if (fpsPoint !== null || isPaused) {
        fpsSeries = pushSeriesPoint(fpsSeries, fpsPoint);
      }
      audioSeries = pushSeriesPoint(audioSeries, toAudioChartPoint(audio));

      const sampledNet = sampleCombinedNetwork(networkSession, hostNetwork, waitingRef.current);
      const network = sampledNet.snapshot;
      let networkRateBps: number | null = null;
      if (network.observable) {
        const nextSample = { networkBytes: network.networkBytes, sampledAtMs: now };
        // Re-anchor when an async bridge attaches its prior session totals so opening HUD doesn't plot a fake burst.
        const providerJustAttached = sampledNet.providerObservable && !hadProviderNetwork && networkWindow.length > 0;
        networkWindow = providerJustAttached ? [nextSample] : appendNetworkSample(networkWindow, nextSample);
        hadProviderNetwork = sampledNet.providerObservable;
        networkRateBps = windowedNetworkRate(networkWindow);
      }
      networkSeries = pushSeriesPoint(networkSeries, networkRateBps);

      setTelemetry({
        metrics: next.metrics,
        fpsSeries,
        audio,
        audioSeries,
        network,
        networkRateBps,
        networkSeries,
      });
    };

    sample();
    const timer = window.setInterval(sample, DEBUG_SAMPLE_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
      audioSession?.stop();
      networkSession?.stop();
    };
  }, [runtime, hostNetwork, open, ready]);

  return telemetry;
}

function formatStateLabel(state: RuntimeStateV1): string {
  if (state === "PAUSED") {
    return "暂停";
  }
  if (state === "RUNNING") {
    return "运行中";
  }
  return "加载中";
}

function formatFrameCount(metrics: PlayerDebugMetrics | null): string {
  if (metrics?.frameCount === null || metrics?.frameCount === undefined) {
    return "不可用";
  }
  return metrics.frameCount.toLocaleString("en-US");
}

function formatCanvasResolution(metrics: PlayerDebugMetrics | null): string {
  if (metrics?.canvasWidth && metrics.canvasHeight) {
    return `${metrics.canvasWidth} × ${metrics.canvasHeight}`;
  }
  return "等待画面";
}

export function PlayerDebugPanel({
  open,
  runtime,
  envelope,
  state,
  volume,
  hostNetwork = null,
  networkWaiting = false,
}: {
  open: boolean;
  runtime: RefObject<PlayerRuntimeV1 | null>;
  envelope: LaunchEnvelopeV1;
  state: RuntimeStateV1;
  volume: number;
  hostNetwork?: RefObject<PlayerHostNetworkTracker | null> | null;
  networkWaiting?: boolean;
}) {
  const ready = state === "RUNNING" || state === "PAUSED";
  const paused = state === "PAUSED";
  const { metrics, fpsSeries, audio, audioSeries, network, networkRateBps, networkSeries } = usePlayerDebugTelemetry(
    open,
    ready,
    paused,
    runtime,
    hostNetwork,
    networkWaiting,
  );

  if (!open) {
    return null;
  }

  const frameSupported = envelope.runtime.capabilities.frameCounter && (!metrics || metrics.frameCount !== null);

  return (
    <>
      <aside className="player-debug-panel is-left is-open" aria-label="运行与性能调试">
        <section>
          <h3>实时</h3>
          <FpsSparklineChart
            series={fpsSeries}
            currentFps={metrics?.fps ?? null}
            paused={paused}
            supported={frameSupported}
          />
          <AudioLevelChart
            series={audioSeries}
            snapshot={audio}
            volume={volume}
            supportsVolume={envelope.runtime.capabilities.volume}
          />
          <NetworkThroughputChart
            series={networkSeries}
            snapshot={network}
            rateBps={networkRateBps}
          />
          <dl>
            <div>
              <dt>运行状态</dt>
              <dd>{formatStateLabel(state)}</dd>
            </div>
            <div>
              <dt>核心帧计数</dt>
              <dd>{formatFrameCount(metrics)}</dd>
            </div>
            <div>
              <dt>画布分辨率</dt>
              <dd>{formatCanvasResolution(metrics)}</dd>
            </div>
          </dl>
          <p className="player-debug-note">帧率按核心提交画面统计；静止或按需重绘时数值可能偏低。</p>
        </section>
        <section>
          <h3>运行环境与显示</h3>
          <dl>
            <div>
              <dt>运行核心</dt>
              <dd title={envelope.session.coreName}>{envelope.session.coreName}</dd>
            </div>
            <div>
              <dt>Provider</dt>
              <dd title={envelope.runtime.providerId}>{envelope.runtime.providerId}</dd>
            </div>
            <div>
              <dt>版本</dt>
              <dd>{envelope.runtime.providerVersion}</dd>
            </div>
            <div>
              <dt>视口</dt>
              <dd>{metrics ? `${metrics.viewportWidth} × ${metrics.viewportHeight}` : "—"}</dd>
            </div>
          </dl>
        </section>
      </aside>
      <aside className="player-debug-panel is-right is-open" aria-label="输入诊断">
        <PlayerInputDebug
          runtimeRef={runtime}
          ready={ready}
          coreName={envelope.session.coreName}
          version={envelope.runtime.providerVersion}
        />
      </aside>
    </>
  );
}

export function formatFps(metrics: PlayerDebugMetrics | null) {
  if (!metrics) {
    return "采样中…";
  }
  if (typeof metrics.fps === "number") {
    return `${metrics.fps.toFixed(1)} FPS`;
  }
  return metrics.frameCount === null ? "不可用" : "采样中…";
}

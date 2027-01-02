import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlayerDebugPanel } from "./player-debug-panel";
import * as playerEnvDebug from "./player-env-debug";
import type {
  LaunchEnvelopeV1,
  PlayerRuntimeV1,
  RuntimeAudioDiagnosticsSnapshotV1,
  RuntimeInputDiagnosticsSnapshotV1,
  RuntimeNetworkDiagnosticsSnapshotV1,
} from "./runtime/contract";
import type { PlayerHostNetworkTracker } from "./player-network-debug";
import { EMPTY_SAVE_SYNC_METRICS } from "./use-save-session";

afterEach(() => {
  cleanup();
  playerEnvDebug.resetWebGlRendererCache();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function fixtureEnvelope(): LaunchEnvelopeV1 {
  return JSON.parse(
    readFileSync(
      resolve(process.cwd(), "../api/runtime-provider/v1/fixtures/valid/checkpoint-restore.json"),
      "utf8",
    ),
  ) as LaunchEnvelopeV1;
}

const emptyInput: RuntimeInputDiagnosticsSnapshotV1 = {
  events: [],
  held: [],
  dropped: 0,
  focus: "GAME",
  keyboard: true,
  gamepad: true,
  delivery: true,
  coreRead: false,
};

const runningAudio: RuntimeAudioDiagnosticsSnapshotV1 = {
  observable: true,
  state: "running",
  sampleRate: 48000,
  channelCount: 2,
  activeContexts: 1,
  rms: 0.25,
  peak: 0.4,
  db: -12,
  clipping: false,
  latencyMs: 10.4,
};

describe("PlayerDebugPanel", () => {
  it("splits runtime/environment on the left and input diagnostics on the right without a header or close button", async () => {
    vi.useFakeTimers();
    let frames = 100;
    let providerBytes = 2 * 1024 * 1024;
    const stopAudio = vi.fn();
    const stopNetwork = vi.fn();
    const stopInput = vi.fn();
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 240;

    const hostNetwork = {
      current: {
        registerEnvelope: vi.fn(),
        readHost: () => ({
          observable: true,
          networkBytes: 512 * 1024,
          cacheHitBytes: 128 * 1024,
          requests: 3,
          inflight: 0,
          retries: 0,
          waiting: false,
          cacheBackend: null,
          memoryCacheBytes: null,
          cacheDegrades: 0,
        }),
        readFallbackContentIO: () => null,
        readDiagnosticLogs: () => [
          { id: 1, atMs: 1_700_000_000_000, code: "OPTIONAL_WAKE_LOCK_UNAVAILABLE", message: "Wake lock off" },
        ],
        dispose: vi.fn(),
      } as PlayerHostNetworkTracker,
    };

    const runtime = {
      current: {
        getFrameCount: () => frames,
        getCanvas: () => canvas,
        startInputDiagnostics: () => ({ read: () => emptyInput, clear: vi.fn(), stop: stopInput }),
        startAudioDiagnostics: () => ({ read: () => runningAudio, stop: stopAudio }),
        getDiagnosticSnapshot: vi.fn(async () => ({
          targetId: "catsystem2",
          videoFilter: { mode: "smooth", webglActive: true },
          core: { schema: "catsystem2-web.diagnostic-bundle.v1", scenes: 3 },
        })),
        startNetworkDiagnostics: () => ({
          read: (): RuntimeNetworkDiagnosticsSnapshotV1 => ({
            observable: true,
            networkBytes: providerBytes,
            cacheHitBytes: 1024 * 1024,
            requests: 12,
            inflight: 1,
            retries: 0,
            waiting: false,
            cacheBackend: "OPFS",
            memoryCacheBytes: 4 * 1024 * 1024,
            cacheDegrades: 0,
          }),
          stop: stopNetwork,
        }),
      } as unknown as PlayerRuntimeV1,
    };

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    const envelope = fixtureEnvelope();
    envelope.runtime.capabilities = { ...envelope.runtime.capabilities, frameCounter: true, volume: true };

    const { container, unmount } = render(
      <PlayerDebugPanel
        open
        runtime={runtime}
        envelope={envelope}
        state="RUNNING"
        volume={0.8}
        hostNetwork={hostNetwork}
        saveDiagnostics={{
          native: true,
          purpose: "play",
          contentLoading: "ON_DEMAND",
          availability: { available: true, reason: null },
          busy: false,
          background: false,
          scheduled: false,
          hasDraft: false,
          statusText: "",
          syncMetrics: {
            ...EMPTY_SAVE_SYNC_METRICS,
            totalSyncs: 3,
            manualSyncs: 1,
            backgroundSyncs: 2,
            nativeTriggers: 5,
          },
        }}
      />,
    );

    expect(screen.queryByRole("button", { name: "关闭调试信息" })).not.toBeInTheDocument();
    expect(screen.queryByText("实时运行诊断")).not.toBeInTheDocument();

    const left = container.querySelector(".player-debug-panel.is-left");
    const right = container.querySelector(".player-debug-panel.is-right");
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    expect(left).toHaveTextContent("运行环境与显示");
    expect(left).toHaveTextContent("GPU / 渲染");
    expect(left).toHaveTextContent("多线程隔离");
    expect(left).toHaveTextContent("实时");
    expect(left).toHaveTextContent("音频输出");
    expect(left).toHaveTextContent("网络流量");
    expect(left).toHaveTextContent("48 kHz · 立体声 · 音量 80% · 10 ms");
    expect(left).toHaveTextContent("累计 2.5 MB · 缓存 1.1 MB · 请求 15");
    expect(right).toHaveTextContent("输入诊断");
    expect(right).toHaveTextContent("缓存与存档");
    expect(right).toHaveTextContent("OPFS");
    expect(right).toHaveTextContent("4.0 MB");
    expect(right).toHaveTextContent("3 次 (自动 2 / 手动 1)");
    expect(right).toHaveTextContent("5 次");
    expect(right).toHaveTextContent("运行日志 (1)");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制完整诊断" }));
    });
    expect(writeText).toHaveBeenCalledOnce();
    const exported = JSON.parse(writeText.mock.calls[0][0] as string) as Record<string, unknown>;
    expect(exported).toHaveProperty("saves");
    expect(exported).toHaveProperty("storage");
    expect(exported).toHaveProperty("diagnostics");
    expect(exported.coreDiagnostics).toEqual({
      targetId: "catsystem2",
      videoFilter: { mode: "smooth", webglActive: true },
      core: { schema: "catsystem2-web.diagnostic-bundle.v1", scenes: 3 },
    });

    act(() => {
      frames += 15;
      providerBytes += 256 * 1024;
      vi.advanceTimersByTime(250);
    });
    expect(left).toHaveTextContent("60.0 FPS");
    expect(left).toHaveTextContent("-12.0 dB");
    expect(left).toHaveTextContent("1.0 MB/s");
    expect(left?.querySelectorAll("svg.player-debug-svg")).toHaveLength(3);

    unmount();
    expect(stopAudio).toHaveBeenCalledOnce();
    expect(stopNetwork).toHaveBeenCalledOnce();
    expect(stopInput).toHaveBeenCalledOnce();
  });

  it("handles unsupported frame counters and older providers without audio diagnostics gracefully", () => {
    const runtime = {
      current: {
        getFrameCount: () => null,
        getCanvas: () => null,
      } as unknown as PlayerRuntimeV1,
    };
    const envelope = fixtureEnvelope();
    envelope.runtime.capabilities = { ...envelope.runtime.capabilities, frameCounter: false, volume: false };

    const { container } = render(
      <PlayerDebugPanel open runtime={runtime} envelope={envelope} state="RUNNING" volume={1} />,
    );
    const left = container.querySelector(".player-debug-panel.is-left");
    expect(left).toHaveTextContent("核心未提供帧计数");
    expect(left).toHaveTextContent("当前核心未提供音频观测");
    expect(left).toHaveTextContent("当前环境未提供网络观测");
  });

  it("re-anchors throughput when an async isolated bridge attaches prior cumulative totals", () => {
    vi.useFakeTimers();
    let bridgeReady = false;
    const hostNetwork = {
      current: {
        registerEnvelope: vi.fn(),
        readHost: () => ({
          observable: true,
          networkBytes: 100 * 1024,
          cacheHitBytes: 0,
          requests: 2,
          inflight: 0,
          retries: 0,
          waiting: false,
          cacheBackend: null,
          memoryCacheBytes: null,
          cacheDegrades: 0,
        }),
        readFallbackContentIO: () => null,
        readDiagnosticLogs: () => [],
        dispose: vi.fn(),
      } as PlayerHostNetworkTracker,
    };
    const runtime = {
      current: {
        getFrameCount: () => 60,
        getCanvas: () => null,
        startNetworkDiagnostics: () => ({
          read: (): RuntimeNetworkDiagnosticsSnapshotV1 =>
            bridgeReady
              ? {
                  observable: true,
                  networkBytes: 3 * 1024 * 1024,
                  cacheHitBytes: 2 * 1024 * 1024,
                  requests: 40,
                  inflight: 0,
                  retries: 0,
                  waiting: false,
                  cacheBackend: null,
                  memoryCacheBytes: null,
                  cacheDegrades: 0,
                }
              : {
                  observable: false,
                  networkBytes: 0,
                  cacheHitBytes: 0,
                  requests: 0,
                  inflight: 0,
                  retries: 0,
                  waiting: false,
                  cacheBackend: null,
                  memoryCacheBytes: null,
                  cacheDegrades: 0,
                },
          stop: vi.fn(),
        }),
      } as unknown as PlayerRuntimeV1,
    };
    const envelope = fixtureEnvelope();
    const { container } = render(
      <PlayerDebugPanel open runtime={runtime} envelope={envelope} state="RUNNING" volume={1} hostNetwork={hostNetwork} />,
    );
    const left = container.querySelector(".player-debug-panel.is-left");
    expect(left).toHaveTextContent("0 B/s");

    act(() => {
      bridgeReady = true;
      vi.advanceTimersByTime(250);
    });
    expect(left).toHaveTextContent("累计 3.1 MB · 缓存 2.0 MB · 请求 42");
    expect(left).toHaveTextContent("0 B/s");
  });

  it("defers WebGL renderer probing until after boot completes and skips probing while closed", async () => {
    vi.useFakeTimers();
    const probeSpy = vi.spyOn(playerEnvDebug, "probeWebGlRendererAsync").mockResolvedValue({
      api: "WebGL2",
      label: "NVIDIA GeForce RTX 4070",
      raw: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)",
      software: false,
      tone: "muted",
    });
    const runtime = {
      current: {
        getFrameCount: () => 10,
        getCanvas: () => null,
      } as unknown as PlayerRuntimeV1,
    };
    const envelope = fixtureEnvelope();

    // Closed panel never probes even when RUNNING.
    const view = render(
      <PlayerDebugPanel open={false} runtime={runtime} envelope={envelope} state="RUNNING" volume={1} />,
    );
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    expect(probeSpy).not.toHaveBeenCalled();

    // Open panel during MOUNTING (boot) defers probing so it never blocks boot/toolbar.
    view.rerender(
      <PlayerDebugPanel open runtime={runtime} envelope={envelope} state="MOUNTING" volume={1} />,
    );
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    expect(probeSpy).not.toHaveBeenCalled();
    expect(view.container.querySelector(".player-debug-panel.is-left")).toHaveTextContent("检测中…");

    // Once RUNNING, the probe runs off the commit microtask via deferred idle/timeout.
    view.rerender(
      <PlayerDebugPanel open runtime={runtime} envelope={envelope} state="RUNNING" volume={1} />,
    );
    expect(probeSpy).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
    });
    expect(probeSpy).toHaveBeenCalledOnce();
    expect(view.container.querySelector(".player-debug-panel.is-left")).toHaveTextContent(
      "NVIDIA GeForce RTX 4070",
    );
  });

  it("displays observable textDiagnostics status and exports it verbatim in full debug report", async () => {
    const textDiagnostics = {
      observable: true,
      sampleCount: 12,
      surfaces: { dialogue: 8, bitmap_font: 4 },
      missingGlyphCount: 0,
      replacementCharCount: 0,
      mojibakeAnomalyCount: 0,
      bitmapFontGlyphs: { "System24.fnt": { geometry: "127x191", glyphs: 34, missing: 0 } },
      recentAnomalies: [],
    };
    const runtime = {
      current: {
        getFrameCount: () => 60,
        getCanvas: () => null,
        getDiagnosticSnapshot: vi.fn(async () => ({
          targetId: "nexas",
          videoFilter: { mode: "original", webglActive: false },
          textDiagnostics,
        })),
      } as unknown as PlayerRuntimeV1,
    };
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    const { container } = render(
      <PlayerDebugPanel open runtime={runtime} envelope={fixtureEnvelope()} state="RUNNING" volume={1} />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    const right = container.querySelector(".player-debug-panel.is-right");
    expect(right).toHaveTextContent("文本与编码");
    expect(right).toHaveTextContent("正常 · 采样 12 · 点阵字体 1");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制完整诊断" }));
    });
    const exported = JSON.parse(writeText.mock.calls[0][0] as string) as Record<string, unknown>;
    expect((exported.coreDiagnostics as Record<string, unknown>).textDiagnostics).toEqual(textDiagnostics);
  });
});

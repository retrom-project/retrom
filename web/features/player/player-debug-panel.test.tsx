import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlayerDebugPanel } from "./player-debug-panel";
import type {
  LaunchEnvelopeV1,
  PlayerRuntimeV1,
  RuntimeAudioDiagnosticsSnapshotV1,
  RuntimeInputDiagnosticsSnapshotV1,
} from "./runtime/contract";

afterEach(() => {
  cleanup();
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
  it("splits runtime/environment on the left and input diagnostics on the right without a header or close button", () => {
    vi.useFakeTimers();
    let frames = 100;
    const stopAudio = vi.fn();
    const stopInput = vi.fn();
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 240;

    const runtime = {
      current: {
        getFrameCount: () => frames,
        getCanvas: () => canvas,
        startInputDiagnostics: () => ({ read: () => emptyInput, clear: vi.fn(), stop: stopInput }),
        startAudioDiagnostics: () => ({ read: () => runningAudio, stop: stopAudio }),
      } as unknown as PlayerRuntimeV1,
    };

    const envelope = fixtureEnvelope();
    envelope.runtime.capabilities = { ...envelope.runtime.capabilities, frameCounter: true, volume: true };

    const { container, unmount } = render(
      <PlayerDebugPanel open runtime={runtime} envelope={envelope} state="RUNNING" volume={0.8} />,
    );

    expect(screen.queryByRole("button", { name: "关闭调试信息" })).not.toBeInTheDocument();
    expect(screen.queryByText("实时运行诊断")).not.toBeInTheDocument();

    const left = container.querySelector(".player-debug-panel.is-left");
    const right = container.querySelector(".player-debug-panel.is-right");
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    expect(left).toHaveTextContent("运行环境与显示");
    expect(left).toHaveTextContent("实时");
    expect(left).toHaveTextContent("音频输出");
    expect(left).toHaveTextContent("48 kHz · 立体声 · 音量 80% · 10 ms");
    expect(right).toHaveTextContent("输入诊断");

    act(() => {
      frames += 15;
      vi.advanceTimersByTime(250);
    });
    expect(left).toHaveTextContent("60.0 FPS");
    expect(left).toHaveTextContent("-12.0 dB");
    expect(left?.querySelectorAll("svg.player-debug-svg")).toHaveLength(2);

    unmount();
    expect(stopAudio).toHaveBeenCalledOnce();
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
  });
});

import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasEmulatorSettings,
  PlayerEmulatorSettings,
  type EmulatorSettingsCapabilities,
} from "./player-settings";
import { runtimeFixture } from "./player-test-fixture";
import { usePlayerSettings } from "./use-player-settings";
import type { PlayerRuntimeV1, RuntimeCapabilitiesV1 } from "./runtime/contract";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function capabilities(
  overrides: Partial<EmulatorSettingsCapabilities> = {},
): EmulatorSettingsCapabilities {
  return {
    nativeSettings: false,
    volume: false,
    videoModes: ["original", "pixel", "smooth"],
    standardGamepad: true,
    ...overrides,
  };
}

describe("PlayerEmulatorSettings render resolution controls", () => {
  it("hides render resolution when the core does not declare renderResolutions", () => {
    render(
      <PlayerEmulatorSettings
        mobile={false}
        capabilities={capabilities()}
        volume={1}
        muted={false}
        renderingMode="pixel"
        onHold={() => undefined}
        onOpenPanel={async () => true}
        onClose={async () => true}
        onVolume={() => undefined}
        onRenderingMode={() => undefined}
        onMute={() => undefined}
      />,
    );
    expect(screen.getByLabelText("画面模式")).toBeTruthy();
    expect(screen.queryByLabelText("渲染清晰度")).toBeNull();
  });

  it("shows render resolution beside video mode when declared and dispatches changes", () => {
    const onRenderResolution = vi.fn();
    const caps = capabilities({
      renderResolutions: ["1080p", "1440p", "720p", "auto", "native"],
    });
    expect(hasEmulatorSettings({ ...caps, videoModes: [] })).toBe(true);
    render(
      <PlayerEmulatorSettings
        mobile={false}
        capabilities={caps}
        volume={1}
        muted={false}
        renderingMode="pixel"
        renderResolution="auto"
        onHold={() => undefined}
        onOpenPanel={async () => true}
        onClose={async () => true}
        onVolume={() => undefined}
        onRenderingMode={() => undefined}
        onRenderResolution={onRenderResolution}
        onMute={() => undefined}
      />,
    );
    const select = screen.getByLabelText("渲染清晰度") as HTMLSelectElement;
    expect(select.value).toBe("auto");
    expect([...select.options].map((option) => option.value)).toEqual([
      "auto",
      "720p",
      "1080p",
      "1440p",
      "native",
    ]);
    fireEvent.change(select, { target: { value: "720p" } });
    expect(onRenderResolution).toHaveBeenCalledWith("720p");
  });

  it("persists hot-switched render resolution and reports errors without overwriting storage", async () => {
    const setRenderResolution = vi.fn<NonNullable<PlayerRuntimeV1["setRenderResolution"]>>(
      async () => undefined,
    );
    const caps: RuntimeCapabilitiesV1 = {
      ...runtimeFixture().getCapabilities(),
      renderResolutions: ["1080p", "720p", "auto", "native"],
    };
    const instance: PlayerRuntimeV1 = {
      ...runtimeFixture("PAUSED"),
      getCapabilities: () => caps,
      setRenderResolution,
    };
    const onError = vi.fn();
    const { result } = renderHook(() => {
      const ref = useRef<PlayerRuntimeV1 | null>(instance);
      return usePlayerSettings(ref, "PAUSED", "kirikiri2", caps, onError);
    });
    expect(result.current.renderResolution).toBe("auto");

    await act(async () => {
      await result.current.changeRenderResolution("720p");
    });
    expect(setRenderResolution).toHaveBeenCalledWith("720p");
    expect(result.current.renderResolution).toBe("720p");
    expect(localStorage.getItem("retrom:render-resolution:kirikiri2")).toBe("720p");

    setRenderResolution.mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      await result.current.changeRenderResolution("native");
    });
    expect(onError).toHaveBeenCalledWith("boom");
    expect(result.current.renderResolution).toBe("720p");
    expect(localStorage.getItem("retrom:render-resolution:kirikiri2")).toBe("720p");
  });

  it("updates derived renderResolution when coreId or capabilities change without remounting", () => {
    localStorage.setItem("retrom:render-resolution:kirikiri2", "720p");
    localStorage.setItem("retrom:render-resolution:other-core", "1440p");
    const baseCaps = runtimeFixture().getCapabilities();
    const fullCaps: RuntimeCapabilitiesV1 = {
      ...baseCaps,
      renderResolutions: ["1080p", "1440p", "720p", "auto", "native"],
    };
    const narrowCaps: RuntimeCapabilitiesV1 = {
      ...baseCaps,
      renderResolutions: ["1080p", "auto"],
    };
    const instance: PlayerRuntimeV1 = {
      ...runtimeFixture("PAUSED"),
      setRenderResolution: vi.fn(async () => undefined),
    };
    const { result, rerender } = renderHook(
      ({ coreId, caps }: { coreId: string; caps: RuntimeCapabilitiesV1 }) => {
        const ref = useRef<PlayerRuntimeV1 | null>(instance);
        return usePlayerSettings(ref, "PAUSED", coreId, caps, vi.fn());
      },
      { initialProps: { coreId: "kirikiri2", caps: fullCaps } },
    );
    expect(result.current.renderResolution).toBe("720p");

    rerender({ coreId: "other-core", caps: fullCaps });
    expect(result.current.renderResolution).toBe("1440p");

    rerender({ coreId: "other-core", caps: narrowCaps });
    expect(result.current.renderResolution).toBe("auto");
  });

  it.each(["opennexas", "advhd"])(
    "defaults visual-novel videoModes without pixel to original and hides sharp pixel mode (%s)",
    async (coreId) => {
      const setVideoMode = vi.fn(async () => undefined);
      const caps: RuntimeCapabilitiesV1 = {
        ...runtimeFixture().getCapabilities(),
        videoModes: ["original", "smooth"],
      };
      const instance: PlayerRuntimeV1 = {
        ...runtimeFixture("RUNNING"),
        getCapabilities: () => caps,
        setVideoMode,
      };
      const { result } = renderHook(() => {
        const ref = useRef<PlayerRuntimeV1 | null>(instance);
        return usePlayerSettings(ref, "RUNNING", coreId, caps, vi.fn());
      });
      expect(result.current.mode).toBe("original");
      await act(async () => {
        await Promise.resolve();
      });
      expect(setVideoMode).toHaveBeenCalledWith("original");

      render(
        <PlayerEmulatorSettings
          mobile={false}
          capabilities={capabilities({ videoModes: ["original", "smooth"] })}
          volume={1}
          muted={false}
          renderingMode="original"
          onHold={() => undefined}
          onOpenPanel={async () => true}
          onClose={async () => true}
          onVolume={() => undefined}
          onRenderingMode={() => undefined}
          onMute={() => undefined}
        />,
      );
      const select = screen.getByLabelText("画面模式") as HTMLSelectElement;
      expect(select.value).toBe("original");
      expect([...select.options].map((option) => option.value)).toEqual(["smooth", "original"]);
      expect(screen.queryByRole("option", { name: "锐利像素" })).toBeNull();
    },
  );
});

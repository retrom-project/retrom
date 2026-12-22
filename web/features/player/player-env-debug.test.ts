import { afterEach, describe, expect, it, vi } from "vitest";
import {
  describeCacheBackend,
  describeRendererString,
  describeSaveDiagnostics,
  formatStorageQuota,
  formatViewportWithDpr,
  probeWebGlRendererAsync,
  readCachedWebGlRenderer,
  resetWebGlRendererCache,
  simplifyRendererName,
} from "./player-env-debug";
import { EMPTY_SAVE_SYNC_METRICS } from "./use-save-session";
import { EMPTY_NETWORK_SNAPSHOT } from "./player-network-debug";

describe("player-env-debug", () => {
  it("simplifies ANGLE GPU strings and flags software renderers", () => {
    expect(
      simplifyRendererName("ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0)"),
    ).toBe("NVIDIA GeForce RTX 4070");
    expect(
      describeRendererString(
        "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
        "WebGL2",
      ),
    ).toMatchObject({ label: "SwiftShader (软解)", software: true, tone: "warn" });
    expect(describeRendererString("Apple M3 Pro", "WebGL2")).toMatchObject({
      label: "Apple M3 Pro",
      software: false,
      tone: "muted",
    });
    expect(describeRendererString(null, "不可用")).toMatchObject({ label: "WebGL 不可用", tone: "warn" });
  });

  it("formats cache backend health, storage quota, and viewport DPR", () => {
    expect(describeCacheBackend({ ...EMPTY_NETWORK_SNAPSHOT, observable: true, cacheBackend: "OPFS" })).toEqual({
      label: "OPFS",
      tone: "good",
    });
    expect(
      describeCacheBackend({ ...EMPTY_NETWORK_SNAPSHOT, observable: true, cacheBackend: "MEMORY", cacheDegrades: 1 }),
    ).toEqual({
      label: "仅内存 (已降级)",
      tone: "warn",
    });
    expect(describeCacheBackend({ ...EMPTY_NETWORK_SNAPSHOT, observable: true, cacheBackend: null })).toEqual({
      label: "浏览器 HTTP 缓存",
      tone: "muted",
    });
    expect(formatStorageQuota({ usageBytes: 128 * 1024 * 1024, quotaBytes: 4 * 1024 * 1024 * 1024, percent: 3 })).toEqual({
      label: "128 MB / 4.00 GB (3%)",
      tone: "muted",
    });
    expect(formatStorageQuota({ usageBytes: 950, quotaBytes: 1000, percent: 95 }).tone).toBe("bad");
    expect(
      formatViewportWithDpr({
        fps: 60,
        frameCount: 10,
        canvasWidth: 320,
        canvasHeight: 240,
        viewportWidth: 1440,
        viewportHeight: 900,
        devicePixelRatio: 2,
      }),
    ).toBe("1440 × 900 @2x");
  });

  it("summarizes save sync counts and highlights rapid native save triggers and sync bursts", () => {
    const now = 100_000;
    const burst = describeSaveDiagnostics({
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
        totalSyncs: 4,
        manualSyncs: 1,
        backgroundSyncs: 3,
        failedSyncs: 0,
        nativeTriggers: 9,
        recentSyncTimestamps: [now - 5_000, now - 3_000, now - 1_000],
        recentTriggerTimestamps: [now - 9_000, now - 8_000, now - 7_000, now - 5_000, now - 3_000, now - 1_000],
        lastSyncAtMs: now - 1_000,
        lastSyncKind: "BACKGROUND",
      },
      nowMs: now,
    });

    expect(burst).toEqual({
      loadingLabel: "按需流式",
      statusLabel: "游戏内存档 · 可保存",
      statusTone: "good",
      syncCountLabel: "4 次 (自动 3 / 手动 1) · 近1分 3",
      syncTone: "warn",
      triggerLabel: "9 次 (近1分 6)",
      triggerTone: "warn",
    });

    const failed = describeSaveDiagnostics({
      native: false,
      purpose: "play",
      contentLoading: "PRELOAD",
      availability: { available: false, reason: "BUSY" },
      busy: false,
      background: false,
      scheduled: false,
      hasDraft: true,
      statusText: "同步失败",
      syncMetrics: { ...EMPTY_SAVE_SYNC_METRICS, failedSyncs: 2 },
      nowMs: now,
    });
    expect(failed).toMatchObject({
      loadingLabel: "整包预载",
      statusLabel: "即时快照 · 草稿待重试",
      statusTone: "warn",
      syncCountLabel: "0 次 · 失败 2",
      syncTone: "bad",
      triggerLabel: null,
    });
  });
});

describe("probeWebGlRendererAsync", () => {
  afterEach(() => {
    resetWebGlRendererCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("probes off the main thread via Worker + OffscreenCanvas, cleans up, and caches in memory and sessionStorage", async () => {
    const terminated = vi.fn();
    const createObjectURL = vi.fn(() => "blob:webgl-probe");
    const revokeObjectURL = vi.fn();
    let createdWorkers = 0;

    class MockWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onmessageerror: (() => void) | null = null;
      terminate = terminated;
      constructor() {
        createdWorkers += 1;
        queueMicrotask(() => {
          this.onmessage?.({
            data: {
              ok: true,
              api: "webgl2",
              raw: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0)",
            },
          } as MessageEvent);
        });
      }
    }

    vi.stubGlobal("Worker", MockWorker);
    vi.stubGlobal("OffscreenCanvas", class MockOffscreenCanvas {});
    vi.spyOn(URL, "createObjectURL").mockImplementation(createObjectURL);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(revokeObjectURL);
    const createElementSpy = vi.spyOn(document, "createElement");

    const [first, second] = await Promise.all([probeWebGlRendererAsync(), probeWebGlRendererAsync()]);
    expect(first).toEqual({
      api: "WebGL2",
      label: "NVIDIA GeForce RTX 4070",
      raw: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0)",
      software: false,
      tone: "muted",
    });
    expect(second).toEqual(first);
    expect(createdWorkers).toBe(1);
    expect(terminated).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:webgl-probe");
    expect(createElementSpy).not.toHaveBeenCalledWith("canvas");

    const third = await probeWebGlRendererAsync();
    expect(third).toEqual(first);
    expect(createdWorkers).toBe(1);
    expect(readCachedWebGlRenderer()).toEqual(first);
    expect(sessionStorage.getItem("retrom:webgl-renderer-v1")).toContain("NVIDIA GeForce RTX 4070");
  });

  it("falls back to main-thread probe when Worker fails and caches the result", async () => {
    const terminated = vi.fn();
    const revokeObjectURL = vi.fn();
    class FailingWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onmessageerror: (() => void) | null = null;
      terminate = terminated;
      constructor() {
        queueMicrotask(() => {
          this.onerror?.();
        });
      }
    }

    vi.stubGlobal("Worker", FailingWorker);
    vi.stubGlobal("OffscreenCanvas", class MockOffscreenCanvas {});
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fail");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(revokeObjectURL);

    const loseContext = vi.fn();
    const fakeGl = {
      RENDERER: 0x1f01,
      getExtension: (name: string) =>
        name === "WEBGL_lose_context" ? { loseContext } : null,
      getParameter: () => "Apple M3 Pro",
    };
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tagName: string) => {
      const element = originalCreateElement(tagName);
      if (tagName === "canvas") {
        (element as HTMLCanvasElement).getContext = vi.fn((contextId: string) =>
          contextId === "webgl2" ? fakeGl : null,
        ) as unknown as HTMLCanvasElement["getContext"];
      }
      return element;
    }) as typeof document.createElement);

    const info = await probeWebGlRendererAsync();
    expect(info).toEqual({
      api: "WebGL2",
      label: "Apple M3 Pro",
      raw: "Apple M3 Pro",
      software: false,
      tone: "muted",
    });
    expect(terminated).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:fail");
    expect(loseContext).toHaveBeenCalledOnce();
  });
});

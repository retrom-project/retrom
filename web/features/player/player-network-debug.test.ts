import { describe, expect, it, vi } from "vitest";
import {
  appendNetworkSample,
  classifyHostResourceTransfer,
  createPlayerHostNetworkTracker,
  describeNetworkState,
  formatByteSize,
  formatCompactRateAxis,
  formatTransferRate,
  mergeNetworkSnapshots,
  networkChartCeiling,
  windowedNetworkRate,
} from "./player-network-debug";
import type { LaunchEnvelopeV1, RuntimeNetworkDiagnosticsSnapshotV1 } from "./runtime/contract";

describe("player-network-debug", () => {
  it("classifies host resource transfers accurately without confusing compression with cache hits", () => {
    expect(classifyHostResourceTransfer({ name: "blob:http://localhost/x", transferSize: 999 })).toEqual({
      counted: false,
      networkBytes: 0,
      cacheHitBytes: 0,
    });
    expect(
      classifyHostResourceTransfer({
        name: "http://localhost/runtime/providers/retrom-runtime/dev/provider.mjs",
        transferSize: 120_400,
        encodedBodySize: 120_000,
        decodedBodySize: 400_000,
      }),
    ).toEqual({ counted: true, networkBytes: 120_400, cacheHitBytes: 0 });
    expect(
      classifyHostResourceTransfer({
        name: "http://localhost/runtime/providers/retrom-runtime/dev/worker.mjs",
        transferSize: 0,
        encodedBodySize: 80_000,
        decodedBodySize: 220_000,
      }),
    ).toEqual({ counted: true, networkBytes: 0, cacheHitBytes: 80_000 });
    expect(
      classifyHostResourceTransfer({
        name: "http://localhost/api/v1/saves/1",
        transferSize: 280,
        encodedBodySize: 15_000,
      }),
    ).toEqual({ counted: true, networkBytes: 280, cacheHitBytes: 15_000 });
  });

  it("tracks session-scoped host transfers and fallback CONTENT_IO_METRICS cleanly", () => {
    const observerCallbacks: Array<(list: { getEntries(): PerformanceEntry[] }) => void> = [];
    const disconnect = vi.fn();
    class FakeObserver {
      constructor(cb: (list: { getEntries(): PerformanceEntry[] }) => void) {
        observerCallbacks.push(cb);
      }
      observe = vi.fn();
      disconnect = disconnect;
    }

    const listeners = new Map<string, Set<EventListener>>();
    const fakeWin = {
      location: { origin: "http://retrom.local", href: "http://retrom.local/play/run-1" },
      PerformanceObserver: FakeObserver,
      performance: { getEntriesByType: vi.fn(() => []) },
      addEventListener: vi.fn((type: string, cb: EventListener) => {
        if (!listeners.has(type)) {
          listeners.set(type, new Set());
        }
        listeners.get(type)?.add(cb);
      }),
      removeEventListener: vi.fn((type: string, cb: EventListener) => {
        listeners.get(type)?.delete(cb);
      }),
    } as unknown as Window;

    const tracker = createPlayerHostNetworkTracker(fakeWin, 500);
    const oldEntry = {
      name: "http://retrom.local/api/v1/runs/old",
      startTime: 100,
      transferSize: 99_999,
      encodedBodySize: 99_999,
    } as unknown as PerformanceEntry;
    const unrelatedEntry = {
      name: "http://retrom.local/_next/static/chunk.js",
      startTime: 600,
      transferSize: 50_000,
      encodedBodySize: 50_000,
    } as unknown as PerformanceEntry;
    const providerEntry = {
      name: "http://retrom.local/runtime/providers/retrom-runtime/v1/module.mjs",
      startTime: 520,
      transferSize: 200_000,
      encodedBodySize: 199_500,
    } as unknown as PerformanceEntry;
    const runEntry = {
      name: "http://retrom.local/api/v1/runs/run-1",
      startTime: 510,
      transferSize: 2_000,
      encodedBodySize: 1_800,
    } as unknown as PerformanceEntry;

    observerCallbacks[0]?.({ getEntries: () => [oldEntry, unrelatedEntry, providerEntry, runEntry] });
    expect(tracker.readHost()).toEqual({
      observable: true,
      networkBytes: 202_000,
      cacheHitBytes: 0,
      requests: 2,
      inflight: 0,
      retries: 0,
      waiting: false,
      cacheBackend: null,
      memoryCacheBytes: null,
      cacheDegrades: 0,
    });

    // Registering envelope matches custom external URLs too.
    const externalEntry = {
      name: "https://cdn.example/game.rom",
      startTime: 700,
      transferSize: 1_024_000,
      encodedBodySize: 1_024_000,
    } as unknown as PerformanceEntry;
    (fakeWin.performance.getEntriesByType as ReturnType<typeof vi.fn>).mockReturnValue([externalEntry]);
    tracker.registerEnvelope({
      runtime: { moduleUrl: "/runtime/providers/retrom-runtime/v1/module.mjs", runtimeBaseUrl: "/runtime/providers/retrom-runtime/v1/" },
      resources: [{ kind: "ROM_BLOB", role: "game", url: "https://cdn.example/game.rom" }],
    } as unknown as LaunchEnvelopeV1);
    expect(tracker.readHost().networkBytes).toBe(1_226_000);

    // Fallback CONTENT_IO_METRICS parsing and non-periodic runtime log capture.
    const diagEvent = {
      detail: {
        code: "CONTENT_IO_METRICS",
        message: JSON.stringify({
          counts: {
            networkBytes: 512_000,
            memoryHitBytes: 64_000,
            persistentHitBytes: 128_000,
            cacheBytesL1: 100_000,
            cacheBytesL2: 400_000,
            cacheDegrades: 1,
            rangeRequests: 2,
            wholeRequests: 1,
            headRequests: 0,
            inflight: 1,
            retries: 0,
          },
        }),
      },
    } as unknown as Event;
    const warnEvent = {
      detail: { code: "OPTIONAL_WAKE_LOCK_UNAVAILABLE", message: "Screen wake lock is unavailable." },
    } as unknown as Event;
    for (const cb of listeners.get("retrom:runtime-diagnostic") ?? []) {
      cb(diagEvent);
      cb(warnEvent);
    }
    expect(tracker.readFallbackContentIO()).toEqual({
      observable: true,
      networkBytes: 512_000,
      cacheHitBytes: 192_000,
      requests: 3,
      inflight: 1,
      retries: 0,
      waiting: false,
      cacheBackend: null,
      memoryCacheBytes: 500_000,
      cacheDegrades: 1,
    });
    expect(tracker.readDiagnosticLogs()).toEqual([
      expect.objectContaining({
        code: "OPTIONAL_WAKE_LOCK_UNAVAILABLE",
        message: "Screen wake lock is unavailable.",
      }),
    ]);

    tracker.dispose();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("computes sliding-window transfer rates, adaptive ceilings, and human-readable status summaries", () => {
    let samples = appendNetworkSample([], { networkBytes: 100_000, sampledAtMs: 0 });
    expect(windowedNetworkRate(samples)).toBe(0);
    samples = appendNetworkSample(samples, { networkBytes: 350_000, sampledAtMs: 250 });
    samples = appendNetworkSample(samples, { networkBytes: 600_000, sampledAtMs: 500 });
    samples = appendNetworkSample(samples, { networkBytes: 850_000, sampledAtMs: 750 });
    samples = appendNetworkSample(samples, { networkBytes: 1_100_000, sampledAtMs: 1_000 });
    expect(windowedNetworkRate(samples)).toBe(1_000_000);

    expect(networkChartCeiling([0, 12_000])).toBe(64 * 1024);
    expect(networkChartCeiling([0, 900_000])).toBe(1024 * 1024);
    expect(networkChartCeiling([0, 2_500_000])).toBe(4 * 1024 * 1024);
    expect(formatCompactRateAxis(64 * 1024)).toBe("64K");
    expect(formatCompactRateAxis(4 * 1024 * 1024)).toBe("4M");
    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(1536)).toBe("1.5 KB");
    expect(formatByteSize(44_879_052)).toBe("42.8 MB");
    expect(formatTransferRate(0)).toBe("0 B/s");
    expect(formatTransferRate(1_572_864)).toBe("1.5 MB/s");

    const combined = mergeNetworkSnapshots(
      {
        observable: true,
        networkBytes: 200_000,
        cacheHitBytes: 0,
        requests: 2,
        inflight: 0,
        retries: 0,
        waiting: false,
        cacheBackend: null,
        memoryCacheBytes: null,
        cacheDegrades: 0,
      },
      {
        observable: true,
        networkBytes: 1_800_000,
        cacheHitBytes: 500_000,
        requests: 8,
        inflight: 2,
        retries: 0,
        waiting: false,
        cacheBackend: "OPFS",
        memoryCacheBytes: 2_048_000,
        cacheDegrades: 0,
      },
      false,
    );
    expect(describeNetworkState(combined, 1_572_864)).toEqual({
      label: "拉取中 (2)",
      tone: "good",
      strokeTone: "network",
      rateText: "1.5 MB/s",
      detail: "累计 1.9 MB · 缓存 488 KB · 请求 10",
    });

    const waitingSnapshot: RuntimeNetworkDiagnosticsSnapshotV1 = { ...combined, waiting: true, retries: 3 };
    expect(describeNetworkState(waitingSnapshot, 0)).toMatchObject({
      label: "网络等待",
      tone: "bad",
      strokeTone: "bad",
    });
    expect(describeNetworkState(null, null)).toMatchObject({ label: "不可用", tone: "muted" });
  });
});

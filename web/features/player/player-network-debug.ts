import type {
  LaunchEnvelopeV1,
  RuntimeNetworkDiagnosticsSnapshotV1,
} from "./runtime/contract";
import { DEBUG_SAMPLE_INTERVAL_MS, type DebugTone } from "./player-debug";

export const NETWORK_WINDOW_MS = 1_000;

export type NetworkRateSample = {
  networkBytes: number;
  sampledAtMs: number;
};

export type NetworkStatusSummary = {
  label: string;
  tone: DebugTone;
  strokeTone: "network" | "warn" | "bad" | "muted";
  rateText: string;
  detail: string;
};

export type RuntimeDiagnosticLogEntry = {
  id: number;
  atMs: number;
  code: string;
  message: string;
};

export interface PlayerHostNetworkTracker {
  registerEnvelope(envelope: LaunchEnvelopeV1): void;
  readHost(): RuntimeNetworkDiagnosticsSnapshotV1;
  readFallbackContentIO(): RuntimeNetworkDiagnosticsSnapshotV1 | null;
  readDiagnosticLogs(): readonly RuntimeDiagnosticLogEntry[];
  dispose(): void;
}

type ResourceTransferLike = {
  name?: unknown;
  startTime?: unknown;
  transferSize?: unknown;
  encodedBodySize?: unknown;
  decodedBodySize?: unknown;
};

type WindowWithPerformanceObserver = Window & {
  PerformanceObserver?: typeof PerformanceObserver;
};

const HOST_PATH_PREFIXES = [
  "/runtime/providers/",
  "/api/v1/runs/",
  "/api/v1/saves/",
  "/run/",
] as const;

const RATE_CEILING_TIERS = [
  64 * 1024,
  256 * 1024,
  1024 * 1024,
  4 * 1024 * 1024,
  10 * 1024 * 1024,
  25 * 1024 * 1024,
  50 * 1024 * 1024,
  100 * 1024 * 1024,
] as const;

export const EMPTY_NETWORK_SNAPSHOT: RuntimeNetworkDiagnosticsSnapshotV1 = {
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
};

const MAX_DIAGNOSTIC_LOGS = 20;

function nonNegativeInteger(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

export function classifyHostResourceTransfer(entry: ResourceTransferLike): {
  counted: boolean;
  networkBytes: number;
  cacheHitBytes: number;
} {
  const url = typeof entry.name === "string" ? entry.name : "";
  if (!/^https?:\/\//iu.test(url)) {
    return { counted: false, networkBytes: 0, cacheHitBytes: 0 };
  }
  const transferSize = nonNegativeInteger(entry.transferSize);
  const encodedBodySize = nonNegativeInteger(entry.encodedBodySize);
  const decodedBodySize = nonNegativeInteger(entry.decodedBodySize);
  if (transferSize === 0 && (encodedBodySize > 0 || decodedBodySize > 0)) {
    return { counted: true, networkBytes: 0, cacheHitBytes: encodedBodySize || decodedBodySize };
  }
  if (transferSize > 0 && encodedBodySize > 0 && transferSize < encodedBodySize) {
    return { counted: true, networkBytes: transferSize, cacheHitBytes: encodedBodySize };
  }
  return { counted: true, networkBytes: transferSize, cacheHitBytes: 0 };
}

function collectEnvelopePrefixes(envelope: LaunchEnvelopeV1, baseHref: string): string[] {
  const prefixes = new Set<string>();
  const add = (raw: string | undefined) => {
    if (!raw) {
      return;
    }
    try {
      prefixes.add(new URL(raw, baseHref).href);
    } catch {
      // Ignore malformed URLs in synthetic test fixtures.
    }
  };
  add(envelope.runtime.moduleUrl);
  add(envelope.runtime.runtimeBaseUrl);
  for (const resource of envelope.resources) {
    if ("url" in resource) {
      add(resource.url);
    } else if ("indexUrl" in resource) {
      add(resource.indexUrl);
    } else if ("files" in resource) {
      for (const file of resource.files) {
        add(file.url);
      }
    }
  }
  return [...prefixes];
}

function matchesSessionUrl(url: string, extraPrefixes: readonly string[], origin: string): boolean {
  if (extraPrefixes.some((prefix) => url.startsWith(prefix))) {
    return true;
  }
  try {
    const parsed = new URL(url);
    if (parsed.origin !== origin) {
      return false;
    }
    return HOST_PATH_PREFIXES.some((prefix) => parsed.pathname.startsWith(prefix));
  } catch {
    return false;
  }
}

function parseContentIoMetric(detail: unknown): RuntimeNetworkDiagnosticsSnapshotV1 | null {
  if (!detail || typeof detail !== "object") {
    return null;
  }
  const record = detail as { code?: unknown; message?: unknown };
  if (record.code !== "CONTENT_IO_METRICS" || typeof record.message !== "string") {
    return null;
  }
  try {
    const parsed = JSON.parse(record.message) as { counts?: Record<string, unknown> };
    const counts = parsed?.counts;
    if (!counts || typeof counts !== "object") {
      return null;
    }
    return {
      observable: true,
      networkBytes: nonNegativeInteger(counts.networkBytes),
      cacheHitBytes: nonNegativeInteger(counts.memoryHitBytes) + nonNegativeInteger(counts.persistentHitBytes),
      requests:
        nonNegativeInteger(counts.rangeRequests) +
        nonNegativeInteger(counts.wholeRequests) +
        nonNegativeInteger(counts.headRequests),
      inflight: nonNegativeInteger(counts.inflight),
      retries: nonNegativeInteger(counts.retries),
      waiting: false,
      cacheBackend: null,
      memoryCacheBytes: nonNegativeInteger(counts.cacheBytesL1) + nonNegativeInteger(counts.cacheBytesL2),
      cacheDegrades: nonNegativeInteger(counts.cacheDegrades),
    };
  } catch {
    return null;
  }
}

function parseDiagnosticLog(detail: unknown, id: number): RuntimeDiagnosticLogEntry | null {
  if (!detail || typeof detail !== "object") {
    return null;
  }
  const record = detail as { code?: unknown; message?: unknown };
  if (typeof record.code !== "string" || !record.code || record.code === "CONTENT_IO_METRICS") {
    return null;
  }
  const message = typeof record.message === "string" ? record.message.slice(0, 240) : "";
  return { id, atMs: Date.now(), code: record.code, message };
}

export function createPlayerHostNetworkTracker(
  win: Window,
  sessionStartMs: number,
): PlayerHostNetworkTracker {
  const perf = win.performance;
  const canGetEntries = Boolean(perf && typeof perf.getEntriesByType === "function");
  const winWithObserver = win as WindowWithPerformanceObserver;
  const ObserverCtor = typeof winWithObserver.PerformanceObserver === "function" ? winWithObserver.PerformanceObserver : null;
  const observable = Boolean(canGetEntries || ObserverCtor);
  const origin = win.location?.origin ?? "";

  const seen = new WeakSet<PerformanceEntry>();
  const extraPrefixes: string[] = [];
  let hostNetworkBytes = 0;
  let hostCacheHitBytes = 0;
  let hostRequests = 0;
  let fallbackContentIO: RuntimeNetworkDiagnosticsSnapshotV1 | null = null;
  const diagnosticLogs: RuntimeDiagnosticLogEntry[] = [];
  let nextLogId = 1;
  let resourceObserver: PerformanceObserver | null = null;
  let disposed = false;

  const consume = (entries: readonly PerformanceEntry[]) => {
    for (const entry of entries) {
      if (seen.has(entry)) {
        continue;
      }
      if (typeof entry.startTime === "number" && entry.startTime < sessionStartMs) {
        seen.add(entry);
        continue;
      }
      if (!matchesSessionUrl(entry.name, extraPrefixes, origin)) {
        continue;
      }
      seen.add(entry);
      const transfer = classifyHostResourceTransfer(entry as unknown as ResourceTransferLike);
      if (!transfer.counted) {
        continue;
      }
      hostNetworkBytes += transfer.networkBytes;
      hostCacheHitBytes += transfer.cacheHitBytes;
      hostRequests += 1;
    }
  };

  const scanResources = () => {
    if (!canGetEntries || !perf) {
      return;
    }
    try {
      consume(perf.getEntriesByType("resource"));
    } catch {
      // Ignore restricted performance APIs.
    }
  };

  if (ObserverCtor) {
    try {
      const observer = new ObserverCtor((list: PerformanceObserverEntryList) => {
        if (!disposed) {
          consume(list.getEntries());
        }
      });
      observer.observe({ type: "resource", buffered: true });
      resourceObserver = observer;
    } catch {
      resourceObserver = null;
      scanResources();
    }
  } else {
    scanResources();
  }

  const onDiagnostic = (event: Event) => {
    if (disposed) {
      return;
    }
    const detail = (event as CustomEvent).detail;
    const metric = parseContentIoMetric(detail);
    if (metric) {
      fallbackContentIO = fallbackContentIO
        ? {
            observable: true,
            networkBytes: Math.max(fallbackContentIO.networkBytes, metric.networkBytes),
            cacheHitBytes: Math.max(fallbackContentIO.cacheHitBytes, metric.cacheHitBytes),
            requests: Math.max(fallbackContentIO.requests, metric.requests),
            inflight: metric.inflight,
            retries: Math.max(fallbackContentIO.retries, metric.retries),
            waiting: false,
            cacheBackend: fallbackContentIO.cacheBackend,
            memoryCacheBytes: metric.memoryCacheBytes,
            cacheDegrades: Math.max(fallbackContentIO.cacheDegrades, metric.cacheDegrades),
          }
        : metric;
      return;
    }
    const log = parseDiagnosticLog(detail, nextLogId);
    if (log) {
      nextLogId += 1;
      diagnosticLogs.push(log);
      if (diagnosticLogs.length > MAX_DIAGNOSTIC_LOGS) {
        diagnosticLogs.shift();
      }
    }
  };
  win.addEventListener("retrom:runtime-diagnostic", onDiagnostic);

  return {
    registerEnvelope(envelope: LaunchEnvelopeV1) {
      if (disposed) {
        return;
      }
      const next = collectEnvelopePrefixes(envelope, win.location?.href ?? "http://localhost/");
      for (const prefix of next) {
        if (!extraPrefixes.includes(prefix)) {
          extraPrefixes.push(prefix);
        }
      }
      scanResources();
    },
    readHost(): RuntimeNetworkDiagnosticsSnapshotV1 {
      if (!observable) {
        return { ...EMPTY_NETWORK_SNAPSHOT };
      }
      if (!disposed && !resourceObserver) {
        scanResources();
      }
      return {
        observable: true,
        networkBytes: hostNetworkBytes,
        cacheHitBytes: hostCacheHitBytes,
        requests: hostRequests,
        inflight: 0,
        retries: 0,
        waiting: false,
        cacheBackend: null,
        memoryCacheBytes: null,
        cacheDegrades: 0,
      };
    },
    readFallbackContentIO(): RuntimeNetworkDiagnosticsSnapshotV1 | null {
      return fallbackContentIO;
    },
    readDiagnosticLogs(): readonly RuntimeDiagnosticLogEntry[] {
      return diagnosticLogs.slice();
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      win.removeEventListener("retrom:runtime-diagnostic", onDiagnostic);
      try {
        resourceObserver?.disconnect();
      } catch {
        // Ignore teardown failures.
      }
      resourceObserver = null;
    },
  };
}

function combineOptionalBytes(a: number | null, b: number | null): number | null {
  if (a === null) {
    return b;
  }
  if (b === null) {
    return a;
  }
  return a + b;
}

export function mergeNetworkSnapshots(
  host: RuntimeNetworkDiagnosticsSnapshotV1 | null,
  provider: RuntimeNetworkDiagnosticsSnapshotV1 | null,
  waiting: boolean,
): RuntimeNetworkDiagnosticsSnapshotV1 {
  const hostActive = Boolean(host?.observable);
  const providerActive = Boolean(provider?.observable);
  if (!hostActive && !providerActive) {
    return { ...EMPTY_NETWORK_SNAPSHOT, waiting };
  }
  const a = hostActive && host ? host : EMPTY_NETWORK_SNAPSHOT;
  const b = providerActive && provider ? provider : EMPTY_NETWORK_SNAPSHOT;
  return {
    observable: true,
    networkBytes: a.networkBytes + b.networkBytes,
    cacheHitBytes: a.cacheHitBytes + b.cacheHitBytes,
    requests: a.requests + b.requests,
    inflight: a.inflight + b.inflight,
    retries: a.retries + b.retries,
    waiting: waiting || a.waiting || b.waiting,
    cacheBackend: b.cacheBackend ?? a.cacheBackend,
    memoryCacheBytes: combineOptionalBytes(a.memoryCacheBytes, b.memoryCacheBytes),
    cacheDegrades: a.cacheDegrades + b.cacheDegrades,
  };
}

export function appendNetworkSample(
  samples: readonly NetworkRateSample[],
  next: NetworkRateSample,
  windowMs = NETWORK_WINDOW_MS,
): NetworkRateSample[] {
  const latest = samples.at(-1);
  if (latest && (next.networkBytes < latest.networkBytes || next.sampledAtMs < latest.sampledAtMs)) {
    return [next];
  }
  const cutoff = next.sampledAtMs - windowMs - DEBUG_SAMPLE_INTERVAL_MS * 2;
  return [...samples.filter((entry) => entry.sampledAtMs >= cutoff), next];
}

export function windowedNetworkRate(
  samples: readonly NetworkRateSample[],
  windowMs = NETWORK_WINDOW_MS,
): number {
  const latest = samples.at(-1);
  if (!latest || samples.length < 2) {
    return 0;
  }
  const targetStart = latest.sampledAtMs - windowMs;
  let anchor: NetworkRateSample | null = null;
  for (const sample of samples) {
    if (sample === latest) {
      continue;
    }
    anchor = sample;
    if (sample.sampledAtMs >= targetStart) {
      break;
    }
  }
  if (!anchor) {
    return 0;
  }
  const elapsedMs = latest.sampledAtMs - anchor.sampledAtMs;
  const deltaBytes = latest.networkBytes - anchor.networkBytes;
  if (elapsedMs <= 0 || deltaBytes <= 0) {
    return 0;
  }
  return Math.round((deltaBytes * 1_000) / elapsedMs);
}

export function networkChartCeiling(series: readonly (number | null)[]): number {
  let peak = 0;
  for (const value of series) {
    if (typeof value === "number" && Number.isFinite(value) && value > peak) {
      peak = value;
    }
  }
  for (const tier of RATE_CEILING_TIERS) {
    if (peak <= tier * 0.92) {
      return tier;
    }
  }
  const step = 50 * 1024 * 1024;
  return Math.ceil((peak * 1.15) / step) * step;
}

export function formatByteSize(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (safe < 1024) {
    return `${Math.round(safe)} B`;
  }
  if (safe < 1024 * 1024) {
    const kb = safe / 1024;
    return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  }
  if (safe < 1024 * 1024 * 1024) {
    const mb = safe / (1024 * 1024);
    return `${mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
  }
  return `${(safe / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatTransferRate(bytesPerSec: number | null): string {
  if (typeof bytesPerSec !== "number" || !Number.isFinite(bytesPerSec)) {
    return "—";
  }
  if (bytesPerSec < 1) {
    return "0 B/s";
  }
  return `${formatByteSize(bytesPerSec)}/s`;
}

export function formatCompactRateAxis(bytesPerSec: number): string {
  if (bytesPerSec >= 1024 * 1024) {
    const mb = bytesPerSec / (1024 * 1024);
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)}M`;
  }
  if (bytesPerSec >= 1024) {
    return `${Math.round(bytesPerSec / 1024)}K`;
  }
  return `${Math.round(bytesPerSec)}`;
}

function formatNetworkDetail(snapshot: RuntimeNetworkDiagnosticsSnapshotV1): string {
  const parts = [
    `累计 ${formatByteSize(snapshot.networkBytes)}`,
    `缓存 ${formatByteSize(snapshot.cacheHitBytes)}`,
    `请求 ${snapshot.requests}`,
  ];
  if (snapshot.retries > 0) {
    parts.push(`重试 ${snapshot.retries}`);
  }
  return parts.join(" · ");
}

export function describeNetworkState(
  snapshot: RuntimeNetworkDiagnosticsSnapshotV1 | null,
  rateBps: number | null,
): NetworkStatusSummary {
  if (!snapshot || !snapshot.observable) {
    return {
      label: "不可用",
      tone: "muted",
      strokeTone: "muted",
      rateText: "—",
      detail: "当前环境未提供网络观测",
    };
  }
  const detail = formatNetworkDetail(snapshot);
  const rateText = formatTransferRate(rateBps);
  if (snapshot.waiting) {
    return { label: "网络等待", tone: "bad", strokeTone: "bad", rateText, detail };
  }
  if (snapshot.retries > 0 && (snapshot.inflight > 0 || (rateBps ?? 0) > 0)) {
    return { label: `重试 ${snapshot.retries}`, tone: "warn", strokeTone: "warn", rateText, detail };
  }
  if (snapshot.inflight > 0) {
    return { label: `拉取中 (${snapshot.inflight})`, tone: "good", strokeTone: "network", rateText, detail };
  }
  if ((rateBps ?? 0) >= 1024) {
    return { label: "传输中", tone: "good", strokeTone: "network", rateText, detail };
  }
  return { label: "空闲", tone: "muted", strokeTone: "network", rateText, detail };
}

import type { ContentLoading } from "./content-loading";
import type {
  LaunchEnvelopeV1,
  RuntimeAudioDiagnosticsSnapshotV1,
  RuntimeCheckpointAvailabilityV1,
  RuntimeInputDiagnosticsSnapshotV1,
  RuntimeNetworkDiagnosticsSnapshotV1,
  RuntimeStateV1,
} from "./runtime/contract";
import type { DebugTone, PlayerDebugMetrics } from "./player-debug";
import { formatByteSize, type RuntimeDiagnosticLogEntry } from "./player-network-debug";
import type { SaveSyncMetrics } from "./use-save-session";

export type WebGlRendererInfo = {
  api: "WebGL2" | "WebGL" | "不可用";
  label: string;
  raw: string | null;
  software: boolean;
  tone: DebugTone;
};

export type IsolationStatus = {
  enabled: boolean;
  sharedArrayBuffer: boolean;
  label: string;
  tone: DebugTone;
};

export type StorageQuotaInfo = {
  usageBytes: number;
  quotaBytes: number;
  percent: number;
};

export type SaveDiagnosticsInput = {
  native: boolean;
  purpose: "play" | "review";
  contentLoading: ContentLoading;
  availability: RuntimeCheckpointAvailabilityV1;
  busy: boolean;
  background: boolean;
  scheduled: boolean;
  hasDraft: boolean;
  statusText: string;
  syncMetrics: SaveSyncMetrics;
  nowMs?: number;
};

export type SaveDiagnosticsSummary = {
  loadingLabel: string;
  statusLabel: string;
  statusTone: DebugTone;
  syncCountLabel: string;
  syncTone: DebugTone;
  triggerLabel: string | null;
  triggerTone: DebugTone;
};

const SOFTWARE_RENDERER_RE = /swiftshader|llvmpipe|softpipe|software|basic render driver|mesa offscreen/iu;
const RAPID_SYNC_BURST_THRESHOLD = 3;
const RAPID_TRIGGER_BURST_THRESHOLD = 6;
const RECENT_WINDOW_MS = 60_000;
const WEBGL_RENDERER_STORAGE_KEY = "retrom:webgl-renderer-v1";
const WORKER_PROBE_TIMEOUT_MS = 4_000;

const WORKER_PROBE_SCRIPT = [
  "try {",
  "  var canvas = new OffscreenCanvas(1, 1);",
  '  var gl2 = canvas.getContext("webgl2");',
  '  var gl = gl2 || canvas.getContext("webgl");',
  "  if (!gl) {",
  '    self.postMessage({ ok: true, api: "none", raw: null });',
  "  } else {",
  '    var api = gl2 ? "webgl2" : "webgl";',
  '    var debugInfo = gl.getExtension("WEBGL_debug_renderer_info");',
  "    var raw = debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);",
  '    var lose = gl.getExtension("WEBGL_lose_context");',
  "    if (lose) { lose.loseContext(); }",
  '    self.postMessage({ ok: true, api: api, raw: typeof raw === "string" ? raw : null });',
  "  }",
  "} catch (err) {",
  "  self.postMessage({ ok: false });",
  "}",
].join("\n");

let cachedRenderer: WebGlRendererInfo | null = null;
let inFlightRendererProbe: Promise<WebGlRendererInfo> | null = null;

function isValidCachedRenderer(value: unknown): value is WebGlRendererInfo {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  const validApi = candidate.api === "WebGL2" || candidate.api === "WebGL" || candidate.api === "不可用";
  const validTone =
    candidate.tone === "good" || candidate.tone === "warn" || candidate.tone === "bad" || candidate.tone === "muted";
  return (
    validApi &&
    validTone &&
    typeof candidate.label === "string" &&
    (typeof candidate.raw === "string" || candidate.raw === null) &&
    typeof candidate.software === "boolean"
  );
}

export function readCachedWebGlRenderer(): WebGlRendererInfo | null {
  if (cachedRenderer) {
    return cachedRenderer;
  }
  if (typeof sessionStorage === "undefined") {
    return null;
  }
  try {
    const raw = sessionStorage.getItem(WEBGL_RENDERER_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isValidCachedRenderer(parsed)) {
      return null;
    }
    cachedRenderer = parsed;
    return cachedRenderer;
  } catch {
    return null;
  }
}

function cacheWebGlRenderer(info: WebGlRendererInfo): WebGlRendererInfo {
  cachedRenderer = info;
  if (typeof sessionStorage !== "undefined") {
    try {
      sessionStorage.setItem(WEBGL_RENDERER_STORAGE_KEY, JSON.stringify(info));
    } catch {
      // Ignore storage quota or private-mode access errors.
    }
  }
  return info;
}

export function resetWebGlRendererCache(): void {
  cachedRenderer = null;
  inFlightRendererProbe = null;
  if (typeof sessionStorage !== "undefined") {
    try {
      sessionStorage.removeItem(WEBGL_RENDERER_STORAGE_KEY);
    } catch {
      // Ignore storage access errors.
    }
  }
}

export function simplifyRendererName(raw: string): string {
  const trimmed = raw.trim();
  if (/swiftshader/iu.test(trimmed)) {
    return "SwiftShader";
  }
  if (/llvmpipe/iu.test(trimmed)) {
    return "llvmpipe";
  }
  const angleMatch = /^ANGLE\s*\(([^,]+),\s*([^,]+)\)/iu.exec(trimmed);
  if (angleMatch) {
    const cleaned = angleMatch[2]
      .replace(/\([^)]*\)/gu, "")
      .replace(/\s+(?:Direct3D\d+|OpenGL|Vulkan|Metal|vs_\d+_\d+|ps_\d+_\d+).*$/iu, "")
      .trim();
    if (cleaned) {
      return cleaned;
    }
  }
  return trimmed;
}

export function describeRendererString(
  raw: string | null,
  api: WebGlRendererInfo["api"],
): WebGlRendererInfo {
  if (!raw || api === "不可用") {
    return { api: "不可用", label: "WebGL 不可用", raw: null, software: false, tone: "warn" };
  }
  const software = SOFTWARE_RENDERER_RE.test(raw);
  const short = simplifyRendererName(raw);
  return {
    api,
    label: software ? `${short} (软解)` : short,
    raw,
    software,
    tone: software ? "warn" : "muted",
  };
}

export function probeWebGlRenderer(): WebGlRendererInfo {
  const cached = readCachedWebGlRenderer();
  if (cached) {
    return cached;
  }
  if (typeof document === "undefined") {
    return { api: "不可用", label: "不可用", raw: null, software: false, tone: "muted" };
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const gl2 = canvas.getContext("webgl2");
    const gl = gl2 ?? canvas.getContext("webgl");
    if (!gl) {
      return cacheWebGlRenderer(describeRendererString(null, "不可用"));
    }
    const api: WebGlRendererInfo["api"] = gl2 ? "WebGL2" : "WebGL";
    const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
    const rawValue = debugInfo
      ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER);
    const lose = gl.getExtension("WEBGL_lose_context");
    lose?.loseContext();
    return cacheWebGlRenderer(describeRendererString(typeof rawValue === "string" ? rawValue : null, api));
  } catch {
    return cacheWebGlRenderer(describeRendererString(null, "不可用"));
  }
}

function canUseOffscreenWorker(): boolean {
  return (
    typeof Worker === "function" &&
    typeof OffscreenCanvas === "function" &&
    typeof Blob === "function" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  );
}

function mapWorkerApi(api: unknown): WebGlRendererInfo["api"] {
  if (api === "webgl2") {
    return "WebGL2";
  }
  if (api === "webgl") {
    return "WebGL";
  }
  return "不可用";
}

function probeWebGlRendererInWorker(): Promise<WebGlRendererInfo | null> {
  if (!canUseOffscreenWorker()) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let url: string | null = null;
    let worker: Worker | null = null;
    let settled = false;
    const finish = (info: WebGlRendererInfo | null) => {
      if (settled) {
        return;
      }
      settled = true;
      globalThis.clearTimeout(timer);
      worker?.terminate();
      if (url) {
        URL.revokeObjectURL(url);
      }
      resolve(info);
    };
    const timer = globalThis.setTimeout(() => finish(null), WORKER_PROBE_TIMEOUT_MS);
    try {
      url = URL.createObjectURL(new Blob([WORKER_PROBE_SCRIPT], { type: "text/javascript" }));
      worker = new Worker(url);
      worker.onmessage = (event: MessageEvent<{ ok?: boolean; api?: unknown; raw?: unknown }>) => {
        if (!event.data?.ok) {
          finish(null);
          return;
        }
        const raw = typeof event.data.raw === "string" ? event.data.raw : null;
        finish(describeRendererString(raw, mapWorkerApi(event.data.api)));
      };
      worker.onerror = () => finish(null);
      worker.onmessageerror = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

export function probeWebGlRendererAsync(): Promise<WebGlRendererInfo> {
  const cached = readCachedWebGlRenderer();
  if (cached) {
    return Promise.resolve(cached);
  }
  if (inFlightRendererProbe) {
    return inFlightRendererProbe;
  }
  const probe = probeWebGlRendererInWorker()
    .then((workerResult) => (workerResult ? cacheWebGlRenderer(workerResult) : probeWebGlRenderer()))
    .finally(() => {
      if (inFlightRendererProbe === probe) {
        inFlightRendererProbe = null;
      }
    });
  inFlightRendererProbe = probe;
  return probe;
}

export function readIsolationStatus(requiresThreads: boolean): IsolationStatus {
  const enabled = typeof globalThis !== "undefined" && globalThis.crossOriginIsolated === true;
  const sharedArrayBuffer = typeof SharedArrayBuffer !== "undefined";
  if (enabled && sharedArrayBuffer) {
    return { enabled: true, sharedArrayBuffer: true, label: "已开启 (SAB)", tone: "good" };
  }
  if (enabled) {
    return { enabled: true, sharedArrayBuffer: false, label: "已开启 (无 SAB)", tone: "warn" };
  }
  return {
    enabled: false,
    sharedArrayBuffer,
    label: "未开启",
    tone: requiresThreads ? "bad" : "muted",
  };
}

export async function readStorageQuota(): Promise<StorageQuotaInfo | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.estimate) {
    return null;
  }
  try {
    const estimate = await navigator.storage.estimate();
    const usageBytes = typeof estimate.usage === "number" && Number.isFinite(estimate.usage) ? Math.max(0, estimate.usage) : 0;
    const quotaBytes = typeof estimate.quota === "number" && Number.isFinite(estimate.quota) ? Math.max(0, estimate.quota) : 0;
    if (quotaBytes <= 0) {
      return null;
    }
    const percent = Math.min(100, Math.round((usageBytes / quotaBytes) * 100));
    return { usageBytes, quotaBytes, percent };
  } catch {
    return null;
  }
}

export function formatStorageQuota(quota: StorageQuotaInfo | null): { label: string; tone: DebugTone } {
  if (!quota) {
    return { label: "不可用", tone: "muted" };
  }
  const tone: DebugTone = quota.percent >= 90 ? "bad" : quota.percent >= 75 ? "warn" : "muted";
  return {
    label: `${formatByteSize(quota.usageBytes)} / ${formatByteSize(quota.quotaBytes)} (${quota.percent}%)`,
    tone,
  };
}

export function formatViewportWithDpr(metrics: PlayerDebugMetrics | null): string {
  if (!metrics) {
    return "—";
  }
  const dpr = Number.isFinite(metrics.devicePixelRatio) && metrics.devicePixelRatio > 0
    ? Number(metrics.devicePixelRatio.toFixed(2))
    : 1;
  return `${metrics.viewportWidth} × ${metrics.viewportHeight} @${dpr}x`;
}

export function describeCacheBackend(
  network: RuntimeNetworkDiagnosticsSnapshotV1 | null,
): { label: string; tone: DebugTone } {
  if (!network || !network.observable) {
    return { label: "—", tone: "muted" };
  }
  const degrades = network.cacheDegrades;
  if (network.cacheBackend === "OPFS") {
    return degrades > 0
      ? { label: `OPFS (降级 ${degrades})`, tone: "warn" }
      : { label: "OPFS", tone: "good" };
  }
  if (network.cacheBackend === "CACHE_BLOCKS") {
    return degrades > 0
      ? { label: `CacheStorage (降级 ${degrades})`, tone: "warn" }
      : { label: "CacheStorage", tone: "good" };
  }
  if (network.cacheBackend === "MEMORY") {
    return { label: degrades > 0 ? "仅内存 (已降级)" : "仅内存", tone: "warn" };
  }
  return { label: "浏览器 HTTP 缓存", tone: "muted" };
}

function countRecent(timestamps: readonly number[], nowMs: number): number {
  const cutoff = nowMs - RECENT_WINDOW_MS;
  let count = 0;
  for (const ts of timestamps) {
    if (ts >= cutoff) {
      count += 1;
    }
  }
  return count;
}

function blockerLabel(reason: string | null | undefined): string {
  if (!reason) {
    return "不可保存";
  }
  if (reason === "NO_SAVE") {
    return "无存档";
  }
  if (reason === "BUSY") {
    return "忙碌";
  }
  if (reason === "NOT_READY") {
    return "未就绪";
  }
  return reason;
}

function resolveSaveStatus(input: SaveDiagnosticsInput): { label: string; tone: DebugTone } {
  const mode = input.native ? "游戏内存档" : "即时快照";
  if (input.purpose === "review") {
    return { label: `${mode} · 预览`, tone: "muted" };
  }
  if (input.busy) {
    return { label: `${mode} · ${input.background ? "后台同步中" : "同步中"}`, tone: "good" };
  }
  if (input.hasDraft) {
    return { label: `${mode} · 草稿待重试`, tone: "warn" };
  }
  if (input.scheduled) {
    return { label: `${mode} · 待后台同步`, tone: "warn" };
  }
  if (!input.availability.available) {
    return { label: `${mode} · ${blockerLabel(input.availability.reason)}`, tone: "muted" };
  }
  return { label: `${mode} · 可保存`, tone: "good" };
}

function formatSyncCountLabel(syncMetrics: SaveSyncMetrics, recentSyncs: number): string {
  const countParts: string[] = [];
  if (syncMetrics.totalSyncs === 0) {
    countParts.push("0 次");
  } else {
    const detail: string[] = [];
    if (syncMetrics.backgroundSyncs > 0) {
      detail.push(`自动 ${syncMetrics.backgroundSyncs}`);
    }
    if (syncMetrics.manualSyncs > 0) {
      detail.push(`手动 ${syncMetrics.manualSyncs}`);
    }
    countParts.push(detail.length > 0 ? `${syncMetrics.totalSyncs} 次 (${detail.join(" / ")})` : `${syncMetrics.totalSyncs} 次`);
  }
  if (syncMetrics.failedSyncs > 0) {
    countParts.push(`失败 ${syncMetrics.failedSyncs}`);
  }
  if (recentSyncs >= RAPID_SYNC_BURST_THRESHOLD) {
    countParts.push(`近1分 ${recentSyncs}`);
  }
  return countParts.join(" · ");
}

function resolveSyncTone(syncMetrics: SaveSyncMetrics, recentSyncs: number): DebugTone {
  if (syncMetrics.failedSyncs > 0) {
    return "bad";
  }
  if (recentSyncs >= RAPID_SYNC_BURST_THRESHOLD) {
    return "warn";
  }
  return syncMetrics.totalSyncs > 0 ? "good" : "muted";
}

export function describeSaveDiagnostics(input: SaveDiagnosticsInput): SaveDiagnosticsSummary {
  const nowMs = input.nowMs ?? Date.now();
  const loadingLabel = input.contentLoading === "PRELOAD" ? "整包预载" : "按需流式";
  const status = resolveSaveStatus(input);
  const { syncMetrics } = input;
  const recentSyncs = countRecent(syncMetrics.recentSyncTimestamps, nowMs);
  const recentTriggers = countRecent(syncMetrics.recentTriggerTimestamps, nowMs);

  const showTrigger = input.native || syncMetrics.nativeTriggers > 0;
  const triggerLabel = showTrigger
    ? `${syncMetrics.nativeTriggers} 次${recentTriggers > 0 ? ` (近1分 ${recentTriggers})` : ""}`
    : null;
  const triggerTone: DebugTone = recentTriggers >= RAPID_TRIGGER_BURST_THRESHOLD ? "warn" : "muted";

  return {
    loadingLabel,
    statusLabel: status.label,
    statusTone: status.tone,
    syncCountLabel: formatSyncCountLabel(syncMetrics, recentSyncs),
    syncTone: resolveSyncTone(syncMetrics, recentSyncs),
    triggerLabel,
    triggerTone,
  };
}

export function formatLogTime(atMs: number): string {
  const date = new Date(atMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function buildFullDebugReport(input: {
  envelope: LaunchEnvelopeV1;
  state: RuntimeStateV1;
  volume: number;
  metrics: PlayerDebugMetrics | null;
  minFps: number | null;
  audio: RuntimeAudioDiagnosticsSnapshotV1 | null;
  network: RuntimeNetworkDiagnosticsSnapshotV1 | null;
  networkRateBps: number | null;
  renderer: WebGlRendererInfo;
  isolation: IsolationStatus;
  quota: StorageQuotaInfo | null;
  save: SaveDiagnosticsInput;
  inputSnapshot: RuntimeInputDiagnosticsSnapshotV1 | null;
  logs: readonly RuntimeDiagnosticLogEntry[];
  coreDiagnostics?: Record<string, unknown> | null;
}): Record<string, unknown> {
  return {
    capturedAt: new Date().toISOString(),
    session: {
      coreName: input.envelope.session.coreName,
      coreId: input.envelope.runtime.coreId,
      providerId: input.envelope.runtime.providerId,
      providerVersion: input.envelope.runtime.providerVersion,
      state: input.state,
      purpose: input.save.purpose,
      contentLoading: input.save.contentLoading,
      saveMode: input.save.native ? "GAME_SAVE" : "SNAPSHOT",
    },
    display: {
      viewport: input.metrics
        ? { width: input.metrics.viewportWidth, height: input.metrics.viewportHeight, dpr: input.metrics.devicePixelRatio }
        : null,
      canvas: input.metrics
        ? { width: input.metrics.canvasWidth, height: input.metrics.canvasHeight }
        : null,
      renderer: input.renderer,
      isolation: input.isolation,
    },
    performance: {
      fps: input.metrics?.fps ?? null,
      minFps: input.minFps,
      frameCount: input.metrics?.frameCount ?? null,
    },
    audio: {
      volume: input.volume,
      snapshot: input.audio,
    },
    network: {
      rateBps: input.networkRateBps,
      snapshot: input.network,
    },
    storage: {
      cacheBackend: input.network?.cacheBackend ?? null,
      memoryCacheBytes: input.network?.memoryCacheBytes ?? null,
      cacheDegrades: input.network?.cacheDegrades ?? 0,
      siteQuota: input.quota,
    },
    saves: {
      availability: input.save.availability,
      busy: input.save.busy,
      background: input.save.background,
      scheduled: input.save.scheduled,
      hasDraft: input.save.hasDraft,
      status: input.save.statusText,
      syncMetrics: input.save.syncMetrics,
    },
    input: input.inputSnapshot,
    coreDiagnostics: input.coreDiagnostics ?? null,
    diagnostics: input.logs,
  };
}

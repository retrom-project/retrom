import {formatByteSize, formatTransferRate} from "./player-network-debug";
import type {RuntimeStartupKindV1, RuntimeStartupTaskV1} from "./runtime/contract";

export const STARTUP_RATE_WINDOW_MS = 2_000;
export const STARTUP_RATE_MIN_WINDOW_MS = 400;
export const STARTUP_RATE_STALL_MS = 2_500;
const STARTUP_RATE_BUFFER_MS = 500;

export type StartupTransferSnapshot = {
  taskId: string;
  kind: RuntimeStartupKindV1;
  loadedBytes: number;
  rateBps: number | null;
};

type TransferSample = {
  loadedBytes: number;
  atMs: number;
};

export const startupLabels: Record<RuntimeStartupKindV1, [string, string]> = {
  LAUNCH_CONFIG: ["启动信息准备中", "启动信息已就绪"],
  PROVIDER_MODULE: ["运行模块准备中", "运行模块已就绪"],
  ENVIRONMENT: ["运行环境准备中", "运行环境已就绪"],
  BIOS: ["BIOS 准备中", "BIOS 已就绪"],
  GAME_CONTENT: ["游戏内容准备中", "游戏内容已就绪"],
  DEPENDENCIES: ["依赖资源准备中", "依赖资源已就绪"],
  CORE_ASSETS: ["核心资源准备中", "核心资源已就绪"],
  CORE_INITIALIZATION: ["核心初始化中", "核心初始化完成"],
  CONTENT_MOUNT: ["游戏内容装载中", "游戏内容装载完成"],
  RESTORE_LOAD: ["存档准备中", "存档已就绪"],
  RESTORE_APPLY: ["存档恢复中", "存档恢复完成"],
  GAME_START: ["游戏启动中", "游戏启动完成"],
  PLAYER_SETUP: ["画面与控制准备中", "画面与控制已就绪"],
};

export const startupTaskNames: Record<RuntimeStartupKindV1, string> = {
  LAUNCH_CONFIG: "启动信息", PROVIDER_MODULE: "运行时模块", ENVIRONMENT: "运行环境",
  BIOS: "BIOS", GAME_CONTENT: "游戏内容", DEPENDENCIES: "依赖资源", CORE_ASSETS: "核心资源",
  CORE_INITIALIZATION: "核心初始化", CONTENT_MOUNT: "内容装载", RESTORE_LOAD: "存档加载",
  RESTORE_APPLY: "存档恢复", GAME_START: "游戏启动", PLAYER_SETUP: "画面与控制",
};

/** Bounded visible history; hidden active tasks cannot reappear on progress updates. */
export class StartupTimeline {
  private rows: RuntimeStartupTaskV1[] = [];
  private readonly hiddenActive = new Map<string, RuntimeStartupTaskV1>();
  private readonly summaries = new Map<string, RuntimeStartupTaskV1>();
  private readonly seen = new Set<string>();
  activeTask(): RuntimeStartupTaskV1 | undefined {
    return this.snapshot().filter(task => task.state === "RUNNING").at(-1) ?? [...this.hiddenActive.values()].at(-1);
  }
  message(): string {
    const active = this.activeTask();
    return active ? startupLabels[active.kind][0] : "正在启动游戏…";
  }
  receive(task: RuntimeStartupTaskV1): RuntimeStartupTaskV1[] {
    if (!isValidStartupTask(task)) {return this.snapshot();}
    if (this.hiddenActive.has(task.id)) {
      const current = this.hiddenActive.get(task.id)!;
      if (current.kind !== task.kind || !!current.summary !== !!task.summary) {return this.snapshot();}
      if (task.state !== "RUNNING") {this.hiddenActive.delete(task.id);}
      else {this.hiddenActive.set(task.id, task);}
      return this.snapshot();
    }
    const index = this.rows.findIndex(row => row.id === task.id);
    if (index >= 0) {
      const current = this.rows[index];
      if (current.kind !== task.kind || current.state !== "RUNNING" || !!current.summary !== !!task.summary) {return this.snapshot();}
      this.rows = this.rows.map((row, position) => position === index ? task : row);
    } else if (task.summary) {
      this.receiveSummary(task);
    } else if (task.state === "RUNNING") {
      if (this.seen.has(task.id)) {return this.snapshot();}
      this.seen.add(task.id);
      this.rows = [...this.rows, task];
    }
    return this.snapshot();
  }

  private receiveSummary(task: RuntimeStartupTaskV1): void {
    const current = this.summaries.get(task.id);
    if (current) {
      if (current.kind !== task.kind) {return;}
      if (task.state === "RUNNING") {this.summaries.set(task.id, task);}
      else {
        if (this.visibleSummary()?.id === task.id) {this.rows.push(task);}
        this.summaries.delete(task.id);
      }
    } else if (task.state === "RUNNING" && !this.seen.has(task.id)) {
      this.seen.add(task.id); this.summaries.set(task.id, task);
    }
  }

  private visibleSummary(): RuntimeStartupTaskV1 | undefined {
    return this.rows.some(task => task.state === "RUNNING") ? undefined : [...this.summaries.values()].at(-1);
  }

  private snapshot(): RuntimeStartupTaskV1[] {
    // Completion moves above active work; progress never changes the relative order of active steps.
    this.rows = [...this.rows.filter(task => task.state !== "RUNNING"), ...this.rows.filter(task => task.state === "RUNNING")];
    const summary = this.visibleSummary();
    while (this.rows.length > (summary ? 2 : 3)) {
      const removed = this.rows.shift()!;
      if (removed.state === "RUNNING") {this.hiddenActive.set(removed.id, removed);}
    }
    return summary ? [...this.rows, summary] : [...this.rows];
  }
}

export function startupPercentage(task: RuntimeStartupTaskV1): number | null {
  if (!task.progress || task.progress.totalBytes === null || task.progress.totalBytes <= 0) {
    return null;
  }
  return Math.floor(task.progress.loadedBytes * 100 / task.progress.totalBytes);
}

export function startupIndeterminateBytes(task: RuntimeStartupTaskV1): number | null {
  if (task.state !== "RUNNING" || !task.progress || task.progress.totalBytes !== null) {
    return null;
  }
  return task.progress.loadedBytes > 0 ? task.progress.loadedBytes : null;
}

export function activeIndeterminateTask(tasks: readonly RuntimeStartupTaskV1[]): RuntimeStartupTaskV1 | null {
  for (let index = tasks.length - 1; index >= 0; index -= 1) {
    const task = tasks[index];
    if (startupIndeterminateBytes(task) !== null) {
      return task;
    }
  }
  return null;
}

export function resolveStartupTransfer(tasks: readonly RuntimeStartupTaskV1[]): StartupTransferSnapshot | null {
  const active = activeIndeterminateTask(tasks);
  if (!active || !active.progress) {
    return null;
  }
  return {
    taskId: active.id,
    kind: active.kind,
    loadedBytes: active.progress.loadedBytes,
    rateBps: null,
  };
}

export function formatStartupTransfer(loadedBytes: number, rateBps: number | null): string {
  const downloaded = `已下载 ${formatByteSize(loadedBytes)}`;
  if (typeof rateBps === "number" && Number.isFinite(rateBps) && rateBps >= 1) {
    return `${downloaded} (${formatTransferRate(rateBps)})`;
  }
  return downloaded;
}

export function isValidStartupTask(task: RuntimeStartupTaskV1): boolean {
  if (!task || typeof task.id !== "string" || task.id.length < 1 || task.id.length > 128 ||
    !Object.hasOwn(startupLabels, task.kind) || !["RUNNING", "COMPLETED", "FAILED"].includes(task.state) ||
    task.summary !== undefined && typeof task.summary !== "boolean") {
    return false;
  }
  return validTaskProgress(task.progress);
}

function validTaskProgress(progress: RuntimeStartupTaskV1["progress"]): boolean {
  if (progress === null) {
    return true;
  }
  if (!progress || !Number.isSafeInteger(progress.loadedBytes) || progress.loadedBytes < 0) {
    return false;
  }
  if (progress.totalBytes === null) {
    return true;
  }
  return Number.isSafeInteger(progress.totalBytes) && progress.totalBytes > 0 && progress.loadedBytes <= progress.totalBytes;
}

/** Tracks live indeterminate downloaded bytes and a smoothed sliding-window transfer rate. */
export class StartupTransferTracker {
  private activeTaskId: string | null = null;
  private activeKind: RuntimeStartupKindV1 | null = null;
  private lastLoadedBytes = 0;
  private lastProgressAtMs: number | null = null;
  private samples: TransferSample[] = [];

  observe(
    tasks: readonly RuntimeStartupTaskV1[],
    nowMs: number,
    networkWaiting = false,
  ): StartupTransferSnapshot | null {
    const active = activeIndeterminateTask(tasks);
    if (!active || !active.progress) {
      this.reset();
      return null;
    }
    const loadedBytes = active.progress.loadedBytes;
    if (this.shouldRestartWindow(active, loadedBytes, nowMs)) {
      return this.restartWindow(active, loadedBytes, nowMs, networkWaiting);
    }
    if (networkWaiting) {
      this.lastLoadedBytes = loadedBytes;
      this.samples = [];
      return this.snapshot(null);
    }
    if (loadedBytes > this.lastLoadedBytes || this.samples.length === 0) {
      this.lastLoadedBytes = loadedBytes;
      this.lastProgressAtMs = nowMs;
      this.samples = appendTransferSample(this.samples, {loadedBytes, atMs: nowMs});
    }
    return this.snapshot(computeStartupRate(this.samples));
  }

  pause(): StartupTransferSnapshot | null {
    this.samples = [];
    this.lastProgressAtMs = null;
    return this.snapshot(null);
  }

  stall(nowMs: number): StartupTransferSnapshot | null {
    if (!this.activeTaskId || !this.activeKind || this.lastLoadedBytes <= 0) {
      return null;
    }
    if (this.lastProgressAtMs !== null && nowMs - this.lastProgressAtMs < STARTUP_RATE_STALL_MS) {
      return this.snapshot(computeStartupRate(this.samples));
    }
    this.samples = [];
    return this.snapshot(null);
  }

  reset(): void {
    this.activeTaskId = null;
    this.activeKind = null;
    this.lastLoadedBytes = 0;
    this.lastProgressAtMs = null;
    this.samples = [];
  }

  private shouldRestartWindow(active: RuntimeStartupTaskV1, loadedBytes: number, nowMs: number): boolean {
    if (active.id !== this.activeTaskId || active.kind !== this.activeKind) {
      return true;
    }
    const latest = this.samples.at(-1);
    if (latest && (loadedBytes < latest.loadedBytes || nowMs < latest.atMs)) {
      return true;
    }
    return this.lastProgressAtMs !== null && nowMs - this.lastProgressAtMs >= STARTUP_RATE_STALL_MS;
  }

  private restartWindow(
    active: RuntimeStartupTaskV1,
    loadedBytes: number,
    nowMs: number,
    networkWaiting: boolean,
  ): StartupTransferSnapshot {
    this.activeTaskId = active.id;
    this.activeKind = active.kind;
    this.lastLoadedBytes = loadedBytes;
    this.lastProgressAtMs = nowMs;
    this.samples = networkWaiting ? [] : [{loadedBytes, atMs: nowMs}];
    return {taskId: active.id, kind: active.kind, loadedBytes, rateBps: null};
  }

  private snapshot(rateBps: number | null): StartupTransferSnapshot | null {
    if (!this.activeTaskId || !this.activeKind || this.lastLoadedBytes <= 0) {
      return null;
    }
    return {
      taskId: this.activeTaskId,
      kind: this.activeKind,
      loadedBytes: this.lastLoadedBytes,
      rateBps,
    };
  }
}

function appendTransferSample(samples: readonly TransferSample[], next: TransferSample): TransferSample[] {
  const cutoff = next.atMs - STARTUP_RATE_WINDOW_MS - STARTUP_RATE_BUFFER_MS;
  return [...samples.filter(entry => entry.atMs >= cutoff), next];
}

function computeStartupRate(samples: readonly TransferSample[]): number | null {
  const latest = samples.at(-1);
  if (!latest || samples.length < 2) {
    return null;
  }
  const targetStart = latest.atMs - STARTUP_RATE_WINDOW_MS;
  const latestAnchorMs = latest.atMs - STARTUP_RATE_MIN_WINDOW_MS;
  let anchor: TransferSample | null = null;
  for (const sample of samples) {
    if (sample.atMs > latestAnchorMs) {
      break;
    }
    anchor = sample;
    if (sample.atMs >= targetStart) {
      break;
    }
  }
  if (!anchor) {
    return null;
  }
  const elapsedMs = latest.atMs - anchor.atMs;
  const deltaBytes = latest.loadedBytes - anchor.loadedBytes;
  if (elapsedMs < STARTUP_RATE_MIN_WINDOW_MS || deltaBytes <= 0) {
    return null;
  }
  const rate = Math.round((deltaBytes * 1_000) / elapsedMs);
  return rate >= 1 ? rate : null;
}

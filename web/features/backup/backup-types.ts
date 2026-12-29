import type { components } from "@/lib/api/generated/schema";
import type { StatusTone } from "@/lib/status";
import { formatBytes } from "@/lib/format-bytes";

export type BackupStatusResponse = components["schemas"]["BackupStatusResponse"];
export type BackupSyncStatus = components["schemas"]["BackupSyncStatus"];
export type BackupActiveUpload = components["schemas"]["BackupActiveUpload"];
export type BackupObject = components["schemas"]["BackupObject"];
export type BackupObjectPage = components["schemas"]["BackupObjectPage"];
export type BackupSnapshotMeta = components["schemas"]["BackupSnapshotMeta"];
export type BackupTaskState = components["schemas"]["BackupTaskState"];
export type BackupTaskIssue = components["schemas"]["BackupTaskIssue"];
export type BackupRestorePreview = components["schemas"]["BackupRestorePreview"];
export type BackupGCResult = components["schemas"]["BackupGCResult"];
export type BackupS3ConfigRequest = components["schemas"]["BackupS3ConfigRequest"];
export type BackupS3TestResult = components["schemas"]["BackupS3TestResult"];
export type BackupConfigRequest = components["schemas"]["BackupConfigRequest"];
export type BackupControlRequest = components["schemas"]["BackupControlRequest"];

export type BackupTabKey = "sync" | "snapshots" | "settings";

export const MIB = 1024 * 1024;

export function objectStatusLabel(status: BackupObject["status"]): {
  label: string;
  tone: StatusTone;
} {
  switch (status) {
    case "synced":
      return { label: "已同步", tone: "good" };
    case "uploading":
      return { label: "同步中", tone: "info" };
    case "pending":
      return { label: "待同步", tone: "warn" };
    case "failed":
      return { label: "同步失败", tone: "bad" };
    case "deleted":
      return { label: "已标记待清理", tone: "neutral" };
  }
}

export function syncStateLabel(state: BackupSyncStatus["state"]): {
  label: string;
  tone: StatusTone;
} {
  switch (state) {
    case "uploading":
      return { label: "正在上传", tone: "info" };
    case "reconciling":
      return { label: "巡检扫描中", tone: "info" };
    case "snapshotting":
      return { label: "生成快照中", tone: "info" };
    case "idle":
      return { label: "运行中 · 待命", tone: "good" };
    case "paused":
      return { label: "已手动暂停", tone: "warn" };
    case "blocked_by_task":
      return { label: "重建任务占用中", tone: "warn" };
    default:
      return { label: "未完成配置", tone: "neutral" };
  }
}

export function sourceTableLabel(table: string): string {
  switch (table) {
    case "game_file_tab":
      return "游戏文件";
    case "game_media_tab":
      return "媒体封面";
    case "bios_file_tab":
      return "运行依赖";
    case "game_translation_tab":
      return "汉化译文";
    default:
      return table;
  }
}

export function categoryLabel(category: string): string {
  switch (category) {
    case "directory":
      return "游戏目录";
    case "tag":
      return "标签";
    case "bios":
      return "运行依赖";
    case "game":
      return "游戏本体";
    case "media":
      return "媒体封面";
    case "translation":
      return "汉化译文";
    default:
      return category;
  }
}

export function taskStatusLabel(status: BackupTaskState["status"]): {
  label: string;
  tone: StatusTone;
} {
  switch (status) {
    case "running":
      return { label: "执行中", tone: "info" };
    case "completed":
      return { label: "已完成", tone: "good" };
    case "completed_with_issues":
      return { label: "完成（含异常项）", tone: "warn" };
    case "failed":
      return { label: "执行失败", tone: "bad" };
    case "cancelled":
      return { label: "已取消", tone: "neutral" };
    default:
      return { label: "空闲", tone: "neutral" };
  }
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) {
    return "0 B/s";
  }
  return `${formatBytes(Math.round(bytesPerSecond))}/s`;
}

export function formatRateLimit(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) {
    return "不限速";
  }
  if (bytesPerSecond % MIB === 0) {
    return `${bytesPerSecond / MIB} MiB/s`;
  }
  if (bytesPerSecond >= MIB) {
    return `${Number((bytesPerSecond / MIB).toFixed(2))} MiB/s`;
  }
  return `${Math.round(bytesPerSecond / 1024)} KiB/s`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) {
    return "—";
  }
  const rounded = Math.ceil(seconds);
  if (rounded < 60) {
    return `${rounded} 秒`;
  }
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  if (mins < 60) {
    return secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours} 小时 ${remMins} 分` : `${hours} 小时`;
}

export function percentOf(part: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round((part / total) * 100)));
}

export function generateRandomMasterKeyHex(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

import type { components } from "@/lib/api/generated/schema";
import type { StatusTone } from "@/lib/status";
import { formatBytes } from "@/lib/format-bytes";

export type BackupStatusResponse = components["schemas"]["BackupStatusResponse"];
export type BackupActiveUpload = components["schemas"]["BackupActiveUpload"];
export type BackupObject = components["schemas"]["BackupObject"];
export type BackupObjectPage = components["schemas"]["BackupObjectPage"];
export type BackupSnapshotMeta = components["schemas"]["BackupSnapshotMeta"];
export type BackupTaskState = components["schemas"]["BackupTaskState"];
export type BackupTaskIssue = components["schemas"]["BackupTaskIssue"];
export type BackupRestorePreview = components["schemas"]["BackupRestorePreview"];
export type BackupRepairVerifyResult = components["schemas"]["BackupRepairVerifyResult"];
export type BackupRepairMissingItem = components["schemas"]["BackupRepairMissingItem"];
export type BackupGCResult = components["schemas"]["BackupGCResult"];
export type BackupResolveAction = components["schemas"]["BackupResolveAction"];

export type BackupTabKey = "sync" | "snapshots" | "repair";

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

export function repairReasonLabel(reason: string): string {
  switch (reason) {
    case "missing":
      return "文件缺失";
    case "corrupted":
      return "校验损坏";
    case "size_mismatch":
      return "大小不符";
    default:
      return reason;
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
    return "—";
  }
  return `${formatBytes(Math.round(bytesPerSecond))}/s`;
}

export function percentOf(part: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round((part / total) * 100)));
}

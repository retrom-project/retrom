"use client";
import { FeedbackBanner, StatusBadge } from "@/components/ui";
import { formatBytes } from "@/lib/format-bytes";
import { formatTime } from "@/lib/format-time";
import { useBrowserTimeZone } from "@/lib/use-browser-time-zone";
import {
  type BackupTaskIssue,
  type BackupTaskState,
  categoryLabel,
  formatSpeed,
  percentOf,
  taskStatusLabel,
} from "./backup-types";

function progressFillClass(status: BackupTaskState["status"]): string {
  if (status === "failed") { return "backup-progress-fill is-bad"; }
  if (status === "completed_with_issues") { return "backup-progress-fill is-warn"; }
  if (status === "completed") { return "backup-progress-fill is-good"; }
  return "backup-progress-fill";
}

function BackupIssuesSection({
  title,
  issues,
  isError,
  renderAction,
}: {
  title: string;
  issues: BackupTaskIssue[];
  isError: boolean;
  renderAction?: (issue: BackupTaskIssue) => React.ReactNode;
}) {
  if (issues.length === 0) {
    return null;
  }
  return (
    <div className="backup-stack">
      <strong>{title}</strong>
      <div className="backup-issues-list">
        {issues.map((issue, idx) => (
          <div className="backup-issue-row" key={`${issue.itemId}-${issue.storageKey ?? idx}`}>
            <div className="backup-issue-main">
              <strong>
                [{categoryLabel(issue.category)}] {issue.displayName}
              </strong>
              <span className={isError ? "backup-error-text" : "backup-mono"}>
                {issue.reason} · {issue.detail}
              </span>
            </div>
            {renderAction ? renderAction(issue) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

function taskHeadline(task: BackupTaskState, expectedKind: "restore" | "repair"): string {
  if (task.currentItem) {
    return task.currentItem;
  }
  if (task.status === "running") {
    return "正在准备…";
  }
  if (task.status === "completed" && task.totalItems === 0 && task.totalBytes === 0) {
    return expectedKind === "repair"
      ? "未发现缺失或损坏的本地文件，无需从 S3 修复"
      : "没有需要写入的新资产，重建已完成";
  }
  if (task.status === "completed") {
    return expectedKind === "repair" ? "本地文件修复已完成" : "游戏库重建已完成";
  }
  if (task.status === "completed_with_issues") {
    return "任务已完成，存在告警或失败项请查看下方明细";
  }
  return "任务已结束";
}

function taskProgressPercent(task: BackupTaskState): number {
  if (task.status === "completed" && task.totalItems === 0 && task.totalBytes === 0) {
    return 100;
  }
  if (task.totalBytes > 0) {
    return percentOf(task.processedBytes, task.totalBytes);
  }
  const doneItems = task.completedItems + task.skippedItems + task.failedItems;
  return percentOf(doneItems, task.totalItems);
}

function formatTaskProgressMeta(task: BackupTaskState, pct: number): string {
  if (task.status === "completed" && task.totalItems === 0 && task.totalBytes === 0) {
    return "100% · 无需下载";
  }
  const speedText = task.status === "running" ? ` · ${formatSpeed(task.bytesPerSecond)}` : "";
  return `${pct}% · ${formatBytes(task.processedBytes)} / ${formatBytes(task.totalBytes)}${speedText}`;
}

export function BackupTaskPanel({
  task,
  expectedKind,
  onCancel,
  cancelling,
  onDismiss,
  dismissing,
  renderFailureAction,
}: {
  task: BackupTaskState;
  expectedKind: "restore" | "repair";
  onCancel: () => void;
  cancelling: boolean;
  onDismiss: () => void;
  dismissing: boolean;
  renderFailureAction?: (issue: BackupTaskIssue) => React.ReactNode;
}) {
  const timeZone = useBrowserTimeZone();
  if (task.status === "idle" || (task.kind && task.kind !== expectedKind)) {
    return null;
  }
  const badge = taskStatusLabel(task.status);
  const pct = taskProgressPercent(task);
  const title = expectedKind === "restore" ? "游戏库重建进度" : "本地文件修复进度";
  const chunkText = task.totalChunks > 0 ? `（分块 ${task.currentChunk}/${task.totalChunks}）` : "";
  const finishedText = task.finishedAtMs ? ` · 结束于 ${formatTime(task.finishedAtMs, timeZone, "full")}` : "";
  const progressMeta = formatTaskProgressMeta(task, pct);

  return (
    <section className="panel" aria-label="任务进度">
      <div className="panel-head">
        <div>
          <h2>{title}</h2>
          <p>
            已完成 {task.completedItems} · 跳过 {task.skippedItems} · 告警 {task.warningItems} · 失败{" "}
            {task.failedItems} / 共 {task.totalItems} 项{finishedText}
          </p>
        </div>
        <div className="backup-actions-row">
          <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
          {task.status === "running" ? (
            <button className="button danger" type="button" disabled={cancelling} onClick={onCancel}>
              {cancelling ? "正在取消…" : "取消任务"}
            </button>
          ) : (
            <button className="button secondary" type="button" disabled={dismissing} onClick={onDismiss}>
              {dismissing ? "关闭中…" : "关闭提示"}
            </button>
          )}
        </div>
      </div>
      <div className="panel-body backup-stack">
        <div className="backup-progress-card">
          <div className="backup-progress-head">
            <strong>{taskHeadline(task, expectedKind)}</strong>
            <span className="backup-progress-meta">{progressMeta}</span>
          </div>
          <div className="backup-progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className={progressFillClass(task.status)} style={{ width: `${pct}%` }} />
          </div>
          {task.currentFile ? (
            <span className="backup-mono">当前文件：{task.currentFile}{chunkText}</span>
          ) : null}
        </div>

        {task.lastError ? <FeedbackBanner tone="bad">{task.lastError}</FeedbackBanner> : null}

        <BackupIssuesSection
          title="告警项（已跳过缺损附属资源，不影响本体入库）"
          issues={task.warnings}
          isError={false}
        />
        <BackupIssuesSection
          title="失败项（可重试、忽略或按需清理失效引用）"
          issues={task.failures}
          isError={true}
          renderAction={renderFailureAction}
        />
      </div>
    </section>
  );
}

"use client";
import Link from "next/link";
import { useState } from "react";
import { FeedbackBanner, StatusBadge } from "@/components/ui";
import { formatBytes } from "@/lib/format-bytes";
import { formatTime } from "@/lib/format-time";
import {
  type BackupActiveUpload,
  type BackupControlRequest,
  type BackupStatusResponse,
  MIB,
  formatDuration,
  formatRateLimit,
  formatSpeed,
  percentOf,
  syncStateLabel,
} from "./backup-types";

const RATE_PRESETS_MIB: Array<[number, string]> = [
  [0, "不限速"],
  [1, "1 MiB/s"],
  [2, "2 MiB/s"],
  [5, "5 MiB/s"],
  [10, "10 MiB/s"],
];

function SyncStatusBanner({
  status,
  allSynced,
  backlogCount,
  timeZone,
}: {
  status: BackupStatusResponse;
  allSynced: boolean;
  backlogCount: number;
  timeZone: string;
}) {
  if (status.task.status === "running") {
    return (
      <FeedbackBanner tone="info">
        当前正在执行游戏库重建任务，后台增量上传与自动快照已自动让行。
      </FeedbackBanner>
    );
  }
  if (!status.sync.enabled) {
    const pausedAt = status.sync.pausedAtMs
      ? `（暂停于 ${formatTime(status.sync.pausedAtMs, timeZone, "compact")}）`
      : "";
    return (
      <FeedbackBanner tone="info">
        自动同步当前已暂停{pausedAt}。已完成分块断点会完整保留，随时可点击「开启同步」继续上传。
      </FeedbackBanner>
    );
  }
  if (status.lastSyncError) {
    return (
      <FeedbackBanner tone="bad">
        最近同步异常：{status.lastSyncError}{" "}
        <Link href="/admin/logs?catalog=backup" className="backup-inline-link">
          查看完整日志
        </Link>
      </FeedbackBanner>
    );
  }
  if (status.summary.failed.count > 0 && backlogCount === 0) {
    return (
      <FeedbackBanner tone="bad">
        有 {status.summary.failed.count} 个文件同步失败，请查看下方明细表或{" "}
        <Link href="/admin/logs?catalog=backup" className="backup-inline-link">
          系统日志
        </Link>{" "}
        后点击「重试失败项」。
      </FeedbackBanner>
    );
  }
  if (allSynced) {
    return (
      <FeedbackBanner tone="good">
        所有活跃游戏库文件均已加密同步至 S3，当前状态可随时生成完整快照。
      </FeedbackBanner>
    );
  }
  return (
    <FeedbackBanner tone="info">
      后台正在增量加密同步（待处理 {backlogCount} 个文件，剩余 {formatBytes(status.sync.remainingBytes)}），完成后将按周期自动生成独立全量快照。
    </FeedbackBanner>
  );
}

function ActiveUploadsPanel({ uploads }: { uploads: BackupActiveUpload[] }) {
  if (uploads.length === 0) {
    return null;
  }
  return (
    <div className="backup-upload-list" aria-label="实时同步进度">
      {uploads.map((up) => {
        const pct = percentOf(up.uploadedBytes, up.plainSizeBytes);
        const chunkDetail =
          up.chunkSizeBytes > 0
            ? `（当前块 ${formatBytes(up.chunkUploadedBytes)} / ${formatBytes(up.chunkSizeBytes)}）`
            : "";
        return (
          <div className="backup-progress-card" key={up.storageKey}>
            <div className="backup-progress-head">
              <strong>{up.displayName}</strong>
              <span className="backup-progress-meta">
                分块 {Math.min(up.chunkIndex + 1, up.chunkCount)}/{up.chunkCount}
                {chunkDetail} · {pct}% · {formatBytes(up.uploadedBytes)} / {formatBytes(up.plainSizeBytes)} ·{" "}
                {formatSpeed(up.bytesPerSecond)}
              </span>
            </div>
            <div className="backup-progress-track">
              <div className="backup-progress-fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function UploadRateLimitBar({
  currentBytesPerSec,
  disabled,
  onApply,
}: {
  currentBytesPerSec: number;
  disabled: boolean;
  onApply: (bytesPerSec: number) => void;
}) {
  const [customMiB, setCustomMiB] = useState("");
  const currentPresetMiB = currentBytesPerSec % MIB === 0 ? currentBytesPerSec / MIB : -1;

  function applyCustom() {
    const parsed = Number(customMiB);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return;
    }
    const bytes = parsed === 0 ? 0 : Math.round(parsed * MIB);
    onApply(bytes);
    setCustomMiB("");
  }

  return (
    <div className="backup-rate-bar">
      <span className="backup-rate-label">上传限速（热生效）</span>
      <div className="backup-actions-row">
        {RATE_PRESETS_MIB.map(([mib, label]) => (
          <button
            key={mib}
            type="button"
            className={currentPresetMiB === mib ? "button" : "button secondary"}
            disabled={disabled}
            onClick={() => onApply(mib * MIB)}
          >
            {label}
          </button>
        ))}
        <div className="backup-rate-custom">
          <input
            type="number"
            min="0"
            max="10240"
            step="0.5"
            aria-label="自定义上传限速 (MiB/s)"
            placeholder="自定义 MiB/s"
            value={customMiB}
            onChange={(event) => setCustomMiB(event.target.value)}
          />
          <button
            type="button"
            className="button secondary"
            disabled={disabled || customMiB.trim() === ""}
            onClick={applyCustom}
          >
            应用
          </button>
        </div>
      </div>
    </div>
  );
}

function formatScheduleSummary(status: BackupStatusResponse, timeZone: string): string {
  if (status.sync.nextScheduledSyncAtMs) {
    return `下次巡检 ${formatTime(status.sync.nextScheduledSyncAtMs, timeZone, "compact")}`;
  }
  if (status.sync.lastCycleFinishedAtMs) {
    return `上次巡检 ${formatTime(status.sync.lastCycleFinishedAtMs, timeZone, "compact")}`;
  }
  return "尚未执行巡检";
}

function SyncControlButtons({
  status,
  allSynced,
  busyAction,
  onToggleSync,
  onSyncNow,
  onRetryFailed,
  onCreateSnapshot,
  onGoSettings,
}: {
  status: BackupStatusResponse;
  allSynced: boolean;
  busyAction: string;
  onToggleSync: (nextEnabled: boolean) => void;
  onSyncNow: () => void;
  onRetryFailed: () => void;
  onCreateSnapshot: () => void;
  onGoSettings: () => void;
}) {
  const actionsDisabled = busyAction !== "" || status.task.status === "running";
  const toggleLabel = busyAction === "control"
    ? "切换中…"
    : status.sync.enabled
      ? "暂停同步"
      : "开启同步";

  return (
    <div className="backup-actions-row">
      <button
        className={status.sync.enabled ? "button secondary" : "button"}
        type="button"
        disabled={busyAction !== ""}
        onClick={() => onToggleSync(!status.sync.enabled)}
      >
        {toggleLabel}
      </button>
      <button
        className="button secondary"
        type="button"
        disabled={actionsDisabled || !status.sync.enabled}
        onClick={onSyncNow}
      >
        {busyAction === "sync" ? "触发中…" : "立即同步"}
      </button>
      {status.summary.failed.count > 0 ? (
        <button
          className="button secondary"
          type="button"
          disabled={actionsDisabled || !status.sync.enabled}
          onClick={onRetryFailed}
        >
          {busyAction === "retry" ? "重置中…" : "重试失败项"}
        </button>
      ) : null}
      <button
        className="button"
        type="button"
        disabled={actionsDisabled || !allSynced}
        onClick={onCreateSnapshot}
      >
        {busyAction === "snapshot" ? "生成中…" : "立即生成快照"}
      </button>
      <button className="button secondary" type="button" onClick={onGoSettings}>
        修改配置
      </button>
    </div>
  );
}

function SyncTelemetryGrid({ status, timeZone }: { status: BackupStatusResponse; timeZone: string }) {
  const snapPeriod = status.snapshotIntervalDays > 0 ? `每 ${status.snapshotIntervalDays} 天` : "仅手动";
  const latestSnapText = status.latestSnapshot
    ? `${formatTime(status.latestSnapshot.createdAtMs, timeZone, "compact")} (${formatBytes(status.latestSnapshot.sizeBytes)})`
    : "暂无快照";

  return (
    <div className="backup-meta-grid">
      <div className="backup-meta-item">
        <span>实时上传总速率</span>
        <strong>{formatSpeed(status.sync.bytesPerSecond)}</strong>
        <small className="backup-mono">限速：{formatRateLimit(status.uploadRateLimitBytesPerSec)}</small>
      </div>
      <div className="backup-meta-item">
        <span>精确剩余待传 / ETA</span>
        <strong>{formatBytes(status.sync.remainingBytes)}</strong>
        <small className="backup-mono">预计剩余：{formatDuration(status.sync.etaSeconds)}</small>
      </div>
      <div className="backup-meta-item">
        <span>本次会话已上传</span>
        <strong>{formatBytes(status.sync.sessionUploadedBytes)}</strong>
        <small className="backup-mono">完成 {status.sync.sessionUploadedFiles} 个文件</small>
      </div>
      <div className="backup-meta-item">
        <span>巡检与快照</span>
        <strong>{formatScheduleSummary(status, timeZone)}</strong>
        <small className="backup-mono">{snapPeriod} · 最新 {latestSnapText}</small>
      </div>
      <div className="backup-meta-item">
        <span>存储桶 / 密钥指纹</span>
        <strong>{status.bucket} / {status.prefix}</strong>
        <small className="backup-mono">
          Key ID: {status.keyId} · {Math.round(status.chunkSizeBytes / MIB)} MiB · {status.concurrency} 并发
        </small>
      </div>
    </div>
  );
}

export function BackupSyncControlPanel({
  status,
  timeZone,
  busyAction,
  onToggleSync,
  onUpdateControl,
  onSyncNow,
  onRetryFailed,
  onCreateSnapshot,
  onGoSettings,
}: {
  status: BackupStatusResponse;
  timeZone: string;
  busyAction: string;
  onToggleSync: (nextEnabled: boolean) => void;
  onUpdateControl: (body: BackupControlRequest) => void;
  onSyncNow: () => void;
  onRetryFailed: () => void;
  onCreateSnapshot: () => void;
  onGoSettings: () => void;
}) {
  const backlogCount = status.summary.pending.count + status.summary.uploading.count;
  const allSynced = backlogCount === 0 && status.summary.failed.count === 0;
  const syncBadge = syncStateLabel(status.sync.state);

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <div className="backup-head-title-row">
            <h2>同步控制与实时详情</h2>
            <StatusBadge tone={syncBadge.tone}>{syncBadge.label}</StatusBadge>
          </div>
          <p>仅同步公共游戏库（目录、标签、BIOS、游戏本体、媒体封面与译文）；排除用户账号与存档。</p>
        </div>
        <SyncControlButtons
          status={status}
          allSynced={allSynced}
          busyAction={busyAction}
          onToggleSync={onToggleSync}
          onSyncNow={onSyncNow}
          onRetryFailed={onRetryFailed}
          onCreateSnapshot={onCreateSnapshot}
          onGoSettings={onGoSettings}
        />
      </div>

      <div className="panel-body backup-stack">
        <SyncStatusBanner
          status={status}
          allSynced={allSynced}
          backlogCount={backlogCount}
          timeZone={timeZone}
        />
        <SyncTelemetryGrid status={status} timeZone={timeZone} />
        <UploadRateLimitBar
          currentBytesPerSec={status.uploadRateLimitBytesPerSec}
          disabled={busyAction !== ""}
          onApply={(bytesPerSec) => onUpdateControl({ uploadRateLimitBytesPerSec: bytesPerSec })}
        />
        <ActiveUploadsPanel uploads={status.activeUploads} />
      </div>
    </section>
  );
}

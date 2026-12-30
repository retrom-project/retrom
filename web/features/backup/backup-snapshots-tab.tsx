"use client";
import Link from "next/link";
import { useRef } from "react";
import { EmptyState, FeedbackBanner } from "@/components/ui";
import { formatBytes } from "@/lib/format-bytes";
import { formatTime } from "@/lib/format-time";
import { useBrowserTimeZone } from "@/lib/use-browser-time-zone";
import { BackupTaskPanel } from "./backup-task-panel";
import type {
  BackupGCResult,
  BackupRestorePreview,
  BackupSnapshotMeta,
  BackupStatusResponse,
} from "./backup-types";

function BackupGCPanel({
  gcGraceDays,
  gcResult,
  busyAction,
  taskRunning,
  onRunGC,
}: {
  gcGraceDays: number;
  gcResult: BackupGCResult | null;
  busyAction: string;
  taskRunning: boolean;
  onRunGC: (dryRun: boolean) => void;
}) {
  const disabled = busyAction !== "" || taskRunning;
  const canExecute = !disabled && Boolean(gcResult && gcResult.candidateObjects > 0);
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>远端 S3 过期分块清理（GC）</h2>
          <p>
            仅清理已删除且超过 {gcGraceDays} 天宽限期、同时不被上方 S3 任何现存快照引用的旧分块。
            若任一保留快照校验异常，清理将自动中止以保护历史备份。
          </p>
        </div>
        <div className="backup-actions-row">
          <button className="button secondary" type="button" disabled={disabled} onClick={() => onRunGC(true)}>
            {busyAction === "gc-dry" ? "计算中…" : "预检可释放空间"}
          </button>
          <button className="button danger" type="button" disabled={!canExecute} onClick={() => onRunGC(false)}>
            {busyAction === "gc-exec" ? "清理中…" : "确认执行远端清理"}
          </button>
        </div>
      </div>
      {gcResult ? (
        <div className="panel-body">
          <FeedbackBanner tone={gcResult.dryRun ? "info" : "good"}>
            {gcResult.dryRun
              ? `预检完成：已校验 ${gcResult.inspectedSnapshots} 份保留快照（保护 ${gcResult.protectedObjects} 个远端对象），可安全回收 ${gcResult.candidateObjects} 个过期对象（预计释放 ${formatBytes(gcResult.reclaimedBytes)}）。`
              : `清理完成：已删除 ${gcResult.deletedObjects} 个对象（${gcResult.deletedChunks} 个分块），释放 ${formatBytes(gcResult.reclaimedBytes)}。`}
          </FeedbackBanner>
        </div>
      ) : null}
    </section>
  );
}

function RestorePreviewPanel({
  preview,
  configuredKeyId,
  skipMissingAttachments,
  disabled,
  starting,
  onSkipMissingChange,
  onStartRestore,
}: {
  preview: BackupRestorePreview;
  configuredKeyId: string;
  skipMissingAttachments: boolean;
  disabled: boolean;
  starting: boolean;
  onSkipMissingChange: (value: boolean) => void;
  onStartRestore: () => void;
}) {
  return (
    <section className="panel" aria-label="重建预检报告">
      <div className="panel-head">
        <div>
          <h2>重建预检报告</h2>
          <p>
            来源：{preview.source === "s3" ? "S3 远端快照" : "本地上传快照"} · 快照 ID{" "}
            {preview.snapshotId || "—"}
          </p>
        </div>
      </div>
      <div className="panel-body backup-stack">
        {!preview.keyMatches ? (
          <FeedbackBanner tone="bad">
            主加密密钥不匹配：快照密钥指纹为 {preview.keyId}，当前服务配置指纹为 {configuredKeyId}，无法解密重建。
          </FeedbackBanner>
        ) : !preview.sufficientDiskSpace ? (
          <FeedbackBanner tone="bad">
            磁盘剩余空间可能不足：预计需要 {formatBytes(preview.requiredBytes)}，当前可用{" "}
            {formatBytes(preview.availableBytes)}。请先扩容或清理磁盘后再开始。
          </FeedbackBanner>
        ) : (
          <FeedbackBanner tone="good">
            密钥指纹校验通过且磁盘空间充足。已存在的同 ID 资产将自动跳过，恢复中断后可再次执行无缝续传。
          </FeedbackBanner>
        )}

        {preview.keyMatches ? (
          <>
            <div className="backup-meta-grid">
              <div className="backup-meta-item"><span>目录 / 已存在</span><strong>{preview.counts.directories} / {preview.existingDirectories}</strong></div>
              <div className="backup-meta-item"><span>标签 / 已存在</span><strong>{preview.counts.tags} / {preview.existingTags}</strong></div>
              <div className="backup-meta-item"><span>运行依赖 BIOS / 已存在</span><strong>{preview.counts.bios} / {preview.existingBios}</strong></div>
              <div className="backup-meta-item"><span>游戏数 / 已存在</span><strong>{preview.counts.games} / {preview.existingGames}</strong></div>
              <div className="backup-meta-item"><span>文件总数 / 总大小</span><strong>{preview.counts.files} · {formatBytes(preview.counts.totalBytes)}</strong></div>
              <div className="backup-meta-item"><span>当前磁盘可用空间</span><strong>{formatBytes(preview.availableBytes)}</strong></div>
            </div>

            <label className="backup-checkbox-row">
              <input
                type="checkbox"
                checked={skipMissingAttachments}
                onChange={(event) => onSkipMissingChange(event.target.checked)}
              />
              <span>
                允许跳过远端缺失或损坏的封面媒体与译文（仅记录告警，确保游戏本体干净入库且不留悬空引用）
              </span>
            </label>

            <div className="backup-actions-row">
              <button className="button" type="button" disabled={disabled} onClick={onStartRestore}>
                {starting ? "启动中…" : "确认开始重建游戏库"}
              </button>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}

export function BackupSnapshotsTab({
  status,
  snapshots,
  snapshotsLoading,
  snapshotsError,
  preview,
  gcResult,
  skipMissingAttachments,
  busyAction,
  onRefreshSnapshots,
  onCreateSnapshot,
  onPreviewS3,
  onPreviewUpload,
  onSkipMissingChange,
  onStartRestore,
  onRunGC,
  onCancelTask,
  onDismissTask,
  onGoSettings,
}: {
  status: BackupStatusResponse;
  snapshots: BackupSnapshotMeta[];
  snapshotsLoading: boolean;
  snapshotsError: string;
  preview: BackupRestorePreview | null;
  gcResult: BackupGCResult | null;
  skipMissingAttachments: boolean;
  busyAction: string;
  onRefreshSnapshots: () => void;
  onCreateSnapshot: () => void;
  onPreviewS3: (snapshotId: string) => void;
  onPreviewUpload: (file: File) => void;
  onSkipMissingChange: (value: boolean) => void;
  onStartRestore: () => void;
  onRunGC: (dryRun: boolean) => void;
  onCancelTask: () => void;
  onDismissTask: () => void;
  onGoSettings: () => void;
}) {
  const timeZone = useBrowserTimeZone();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!status.s3Configured) {
    return (
      <EmptyState
        title="请先配置 S3 远程存储"
        description="在空实例重建或拉取远端全量快照前，请先在「存储与配置」中填写与备份时一致的 S3 凭据与主加密密钥。"
        action={
          <button className="button" type="button" onClick={onGoSettings}>
            前往存储与配置
          </button>
        }
      />
    );
  }

  const taskRunning = status.task.status === "running";
  const actionsDisabled = busyAction !== "" || taskRunning;
  const cryptoDisabled = actionsDisabled || !status.enabled;

  return (
    <div className="backup-stack">
      {!status.enabled ? (
        <FeedbackBanner tone="info">
          已连接 S3 远程存储，可浏览与下载加密快照文件；如需执行预检重建、生成新快照或远端 GC，请先前往「存储与配置」填入主加密密钥。
        </FeedbackBanner>
      ) : null}

      <BackupTaskPanel
        task={status.task}
        onCancel={onCancelTask}
        cancelling={busyAction === "cancel"}
        onDismiss={onDismissTask}
        dismissing={busyAction === "dismiss"}
      />

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>全量加密快照列表</h2>
            <p>每份快照均为完整独立的个体，无需合并旧快照，可直接从任意一份一键重建完整游戏库。</p>
          </div>
          <div className="backup-actions-row">
            <button
              className="button secondary"
              type="button"
              disabled={snapshotsLoading || busyAction !== ""}
              onClick={onRefreshSnapshots}
            >
              刷新列表
            </button>
            <button
              className="button secondary"
              type="button"
              disabled={cryptoDisabled}
              onClick={() => fileInputRef.current?.click()}
            >
              {busyAction === "preview-upload" ? "解析中…" : "上传本地快照预检"}
            </button>
            <input
              ref={fileInputRef}
              className="backup-file-input"
              type="file"
              accept=".retrom-snap,application/octet-stream"
              onChange={(event) => {
                const selected = event.target.files?.[0];
                event.target.value = "";
                if (selected) { onPreviewUpload(selected); }
              }}
            />
            <button className="button" type="button" disabled={cryptoDisabled} onClick={onCreateSnapshot}>
              {busyAction === "snapshot" ? "生成中…" : "立即生成快照"}
            </button>
          </div>
        </div>
        <div className="panel-body backup-stack">
          {snapshotsError ? (
            <FeedbackBanner tone="bad">
              无法读取远端 S3 快照列表：{snapshotsError}{" "}
              <Link href="/admin/logs?catalog=backup" className="backup-inline-link">
                查看系统日志
              </Link>
            </FeedbackBanner>
          ) : null}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>快照时间</th>
                  <th>快照 ID</th>
                  <th>加密清单体积</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {snapshotsLoading && snapshots.length === 0 ? (
                  <tr><td colSpan={4}>正在读取 S3 快照清单…</td></tr>
                ) : snapshots.length === 0 ? (
                  <tr>
                    <td colSpan={4}>
                      {snapshotsError
                        ? "当前无法连接到 S3 远端存储，请检查存储配置或系统日志后点击「刷新列表」。"
                        : "远端暂无快照；待文件同步完毕后会自动生成首份基线快照，也可手动点击生成。"}
                    </td>
                  </tr>
                ) : (
                  snapshots.map((snap) => (
                    <tr key={snap.snapshotId}>
                      <td><strong>{formatTime(snap.createdAtMs, timeZone, "full")}</strong></td>
                      <td className="backup-mono">{snap.snapshotId}</td>
                      <td>{formatBytes(snap.sizeBytes)}</td>
                      <td>
                        <div className="backup-actions-row">
                          <a
                            className="button secondary"
                            href={`/api/v1/admin/backup/snapshots/${encodeURIComponent(snap.snapshotId)}/download`}
                          >
                            下载加密文件
                          </a>
                          <button
                            className="button"
                            type="button"
                            disabled={cryptoDisabled}
                            onClick={() => onPreviewS3(snap.snapshotId)}
                          >
                            {busyAction === `preview-${snap.snapshotId}` ? "预检中…" : "预检并重建"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {preview ? (
        <RestorePreviewPanel
          preview={preview}
          configuredKeyId={status.keyId}
          skipMissingAttachments={skipMissingAttachments}
          disabled={cryptoDisabled}
          starting={busyAction === "restore"}
          onSkipMissingChange={onSkipMissingChange}
          onStartRestore={onStartRestore}
        />
      ) : null}

      {status.enabled ? (
        <BackupGCPanel
          gcGraceDays={status.gcGraceDays}
          gcResult={gcResult}
          busyAction={busyAction}
          taskRunning={taskRunning}
          onRunGC={onRunGC}
        />
      ) : null}
    </div>
  );
}

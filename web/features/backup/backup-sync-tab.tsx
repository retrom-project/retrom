"use client";
import { EmptyState, FeedbackBanner, Kpi, StatusBadge } from "@/components/ui";
import { formatBytes } from "@/lib/format-bytes";
import { formatTime } from "@/lib/format-time";
import { useBrowserTimeZone } from "@/lib/use-browser-time-zone";
import {
  type BackupActiveUpload,
  type BackupObjectPage,
  type BackupStatusResponse,
  formatSpeed,
  objectStatusLabel,
  percentOf,
  sourceTableLabel,
} from "./backup-types";

const ENV_HINTS: Array<[string, string]> = [
  ["RETROM_BACKUP_S3_BUCKET", "必填，目标 S3 Bucket 名称"],
  ["RETROM_BACKUP_S3_ENDPOINT", "可选，R2 / MinIO / OSS / B2 等兼容服务地址"],
  ["RETROM_BACKUP_S3_ACCESS_KEY_ID / SECRET_ACCESS_KEY", "必填，对象存储访问凭据"],
  ["RETROM_BACKUP_ENCRYPTION_KEY", "必填，32 字节主加密密钥（64 位 hex 或 base64:...）"],
  ["RETROM_BACKUP_CHUNK_SIZE_MIB", "可选，默认 128 MiB（范围 16–512）"],
  ["RETROM_BACKUP_UPLOAD_LIMIT_MIB_PER_SEC", "可选，上传总限速（MiB/s），默认 1（0 表示不限速）"],
  ["RETROM_BACKUP_SNAPSHOT_INTERVAL_DAYS", "可选，自动全量快照周期，默认 7 天（0 为仅手动）"],
];

function SyncStatusBanner({
  lastSyncError,
  allSynced,
  backlogCount,
  failedCount,
}: {
  lastSyncError: string;
  allSynced: boolean;
  backlogCount: number;
  failedCount: number;
}) {
  if (lastSyncError) {
    return <FeedbackBanner tone="bad">最近同步异常：{lastSyncError}</FeedbackBanner>;
  }
  if (failedCount > 0 && backlogCount === 0) {
    return (
      <FeedbackBanner tone="bad">
        有 {failedCount} 个文件同步失败，请查看下方明细表中的错误原因后点击「重试失败项」。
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
      后台正在增量加密同步（待处理 {backlogCount} 个文件），完成后将按周期自动生成独立全量快照。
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
        return (
          <div className="backup-progress-card" key={up.storageKey}>
            <div className="backup-progress-head">
              <strong>{up.displayName}</strong>
              <span className="backup-progress-meta">
                分块 {Math.min(up.chunkIndex + 1, up.chunkCount)}/{up.chunkCount} · {pct}% ·{" "}
                {formatBytes(up.uploadedBytes)} / {formatBytes(up.plainSizeBytes)} ·{" "}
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

function BackupObjectsTable({
  objects,
  loading,
  timeZone,
  statusFilter,
  tableFilter,
  searchQuery,
  offset,
  limit,
  onStatusFilterChange,
  onTableFilterChange,
  onSearchChange,
  onPageChange,
}: {
  objects: BackupObjectPage | null;
  loading: boolean;
  timeZone: string;
  statusFilter: string;
  tableFilter: string;
  searchQuery: string;
  offset: number;
  limit: number;
  onStatusFilterChange: (value: string) => void;
  onTableFilterChange: (value: string) => void;
  onSearchChange: (value: string) => void;
  onPageChange: (nextOffset: number) => void;
}) {
  const totalObjects = objects?.total ?? 0;
  const truncated = Boolean(objects?.truncated);
  const items = objects?.items ?? [];

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>文件同步明细表</h2>
          <p>
            {truncated
              ? `仅展示最新 ${totalObjects} 条记录（超过上限，请通过搜索或状态/类型筛选缩小范围）`
              : `共 ${totalObjects} 条备份映射记录`}
          </p>
        </div>
      </div>
      <div className="panel-body">
        <div className="filter-bar">
          <div className="filter-controls">
            <label className="filter-control filter-search">
              <span className="filter-label">搜索名称或路径</span>
              <div className="search">
                <input
                  type="search"
                  value={searchQuery}
                  placeholder="按游戏名、BIOS 或 storageKey 检索"
                  onChange={(event) => onSearchChange(event.target.value)}
                />
              </div>
            </label>
            <label className="filter-control">
              <span className="filter-label">同步状态</span>
              <select value={statusFilter} onChange={(event) => onStatusFilterChange(event.target.value)}>
                <option value="">全部状态</option>
                <option value="synced">已同步</option>
                <option value="uploading">同步中</option>
                <option value="pending">待同步</option>
                <option value="failed">同步失败</option>
                <option value="deleted">已标记待清理</option>
              </select>
            </label>
            <label className="filter-control">
              <span className="filter-label">资产类型</span>
              <select value={tableFilter} onChange={(event) => onTableFilterChange(event.target.value)}>
                <option value="">全部类型</option>
                <option value="game_file_tab">游戏文件</option>
                <option value="game_media_tab">媒体封面</option>
                <option value="bios_file_tab">运行依赖</option>
                <option value="game_translation_tab">汉化译文</option>
              </select>
            </label>
          </div>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>资产名称 / 存储路径</th>
                <th>类型</th>
                <th>大小</th>
                <th>分块进度</th>
                <th>状态</th>
                <th>最近更新</th>
              </tr>
            </thead>
            <tbody>
              {loading && !objects ? (
                <tr><td colSpan={6}>正在加载同步记录…</td></tr>
              ) : items.length === 0 ? (
                <tr><td colSpan={6}>暂无符合条件的备份文件记录。</td></tr>
              ) : (
                items.map((item) => {
                  const st = objectStatusLabel(item.status);
                  return (
                    <tr key={item.storageKey}>
                      <td>
                        <strong>{item.displayName || item.storageKey}</strong>
                        <small className="backup-mono">{item.storageKey}</small>
                        {item.lastError ? <div className="backup-error-text">{item.lastError}</div> : null}
                      </td>
                      <td>{sourceTableLabel(item.sourceTable)}</td>
                      <td>{formatBytes(item.plainSizeBytes)}</td>
                      <td className="backup-mono">{item.uploadedChunks} / {item.chunkCount}</td>
                      <td><StatusBadge tone={st.tone}>{st.label}</StatusBadge></td>
                      <td>{formatTime(item.syncedAtMs ?? item.updatedAtMs, timeZone, "compact")}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      {totalObjects > limit ? (
        <div className="backup-pager">
          <span>第 {offset + 1}–{Math.min(offset + limit, totalObjects)} 条，共 {totalObjects} 条</span>
          <div className="backup-actions-row">
            <button
              className="button secondary"
              type="button"
              disabled={offset <= 0}
              onClick={() => onPageChange(Math.max(0, offset - limit))}
            >
              上一页
            </button>
            <button
              className="button secondary"
              type="button"
              disabled={offset + limit >= totalObjects}
              onClick={() => onPageChange(offset + limit)}
            >
              下一页
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function BackupSyncTab({
  status,
  objects,
  objectsLoading,
  statusFilter,
  tableFilter,
  searchQuery,
  offset,
  limit,
  busyAction,
  onStatusFilterChange,
  onTableFilterChange,
  onSearchChange,
  onPageChange,
  onSyncNow,
  onRetryFailed,
  onCreateSnapshot,
}: {
  status: BackupStatusResponse;
  objects: BackupObjectPage | null;
  objectsLoading: boolean;
  statusFilter: string;
  tableFilter: string;
  searchQuery: string;
  offset: number;
  limit: number;
  busyAction: string;
  onStatusFilterChange: (value: string) => void;
  onTableFilterChange: (value: string) => void;
  onSearchChange: (value: string) => void;
  onPageChange: (nextOffset: number) => void;
  onSyncNow: () => void;
  onRetryFailed: () => void;
  onCreateSnapshot: () => void;
}) {
  const timeZone = useBrowserTimeZone();
  if (!status.enabled) {
    return (
      <EmptyState
        title="S3 旁路备份尚未启用"
        description="配置 S3 对象存储环境变量与 32 字节主加密密钥后重启后端，系统将自动增量加密同步游戏库资产，并按周期生成可独立重建的全量加密快照。"
        action={
          <div className="backup-env-table">
            {ENV_HINTS.map(([key, note]) => (
              <div className="backup-env-row" key={key}>
                <code>{key}</code>
                <span>{note}</span>
              </div>
            ))}
          </div>
        }
      />
    );
  }

  const backlogCount = status.summary.pending.count + status.summary.uploading.count;
  const backlogBytes = status.summary.pending.bytes + status.summary.uploading.bytes;
  const allSynced = backlogCount === 0 && status.summary.failed.count === 0;
  const actionsDisabled = busyAction !== "" || status.task.status === "running";
  const snapPeriod = status.snapshotIntervalDays > 0 ? `每 ${status.snapshotIntervalDays} 天` : "仅手动";
  const uploadLimitText = status.uploadRateLimitBytesPerSec > 0
    ? `限速 ${Math.round(status.uploadRateLimitBytesPerSec / (1024 * 1024))} MiB/s`
    : "不限速";
  const latestSnapText = status.latestSnapshot
    ? `${formatTime(status.latestSnapshot.createdAtMs, timeZone, "compact")} (${formatBytes(status.latestSnapshot.sizeBytes)})`
    : "暂无快照";

  return (
    <div className="backup-stack">
      <div className="kpi-grid">
        <Kpi label="已同步文件" value={status.summary.synced.count} note={`累计 ${formatBytes(status.summary.synced.bytes)}`} tone="cyan" />
        <Kpi label="待同步 / 同步中" value={backlogCount} note={`剩余 ${formatBytes(backlogBytes)}`} tone="purple" />
        <Kpi
          label="失败待重试"
          value={status.summary.failed.count}
          note={status.summary.failed.count > 0 ? `涉及 ${formatBytes(status.summary.failed.bytes)}` : "无异常"}
          tone="amber"
        />
        <Kpi label="远端待清理" value={status.summary.deleted.count} note={`宽限 ${status.gcGraceDays} 天 · ${formatBytes(status.summary.deleted.bytes)}`} tone="slate" />
      </div>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>备份配置与同步控制</h2>
            <p>仅同步公共游戏库（目录、标签、BIOS、游戏本体、媒体封面与译文）；排除用户账号与存档。</p>
          </div>
          <div className="backup-actions-row">
            <button className="button secondary" type="button" disabled={actionsDisabled} onClick={onSyncNow}>
              {busyAction === "sync" ? "触发中…" : "立即同步"}
            </button>
            {status.summary.failed.count > 0 ? (
              <button className="button secondary" type="button" disabled={actionsDisabled} onClick={onRetryFailed}>
                {busyAction === "retry" ? "重置中…" : "重试失败项"}
              </button>
            ) : null}
            <button className="button" type="button" disabled={actionsDisabled || !allSynced} onClick={onCreateSnapshot}>
              {busyAction === "snapshot" ? "生成中…" : "立即生成快照"}
            </button>
          </div>
        </div>
        <div className="panel-body backup-stack">
          <SyncStatusBanner
            lastSyncError={status.lastSyncError}
            allSynced={allSynced}
            backlogCount={backlogCount}
            failedCount={status.summary.failed.count}
          />
          <div className="backup-meta-grid">
            <div className="backup-meta-item"><span>存储桶 / 前缀</span><strong>{status.bucket} / {status.prefix}</strong></div>
            <div className="backup-meta-item"><span>加密密钥指纹 (Key ID)</span><strong>{status.keyId}</strong></div>
            <div className="backup-meta-item"><span>分块 / 并发 / 上传限速</span><strong>{Math.round(status.chunkSizeBytes / (1024 * 1024))} MiB · {status.concurrency} 并发 · {uploadLimitText}</strong></div>
            <div className="backup-meta-item"><span>自动快照周期 / 保留</span><strong>{snapPeriod} · 保留 {status.snapshotKeep} 份</strong></div>
            <div className="backup-meta-item"><span>最新全量快照</span><strong>{latestSnapText}</strong></div>
          </div>
          <ActiveUploadsPanel uploads={status.activeUploads} />
        </div>
      </section>

      <BackupObjectsTable
        objects={objects}
        loading={objectsLoading}
        timeZone={timeZone}
        statusFilter={statusFilter}
        tableFilter={tableFilter}
        searchQuery={searchQuery}
        offset={offset}
        limit={limit}
        onStatusFilterChange={onStatusFilterChange}
        onTableFilterChange={onTableFilterChange}
        onSearchChange={onSearchChange}
        onPageChange={onPageChange}
      />
    </div>
  );
}

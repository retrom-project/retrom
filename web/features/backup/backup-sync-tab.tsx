"use client";
import { EmptyState, Kpi, StatusBadge } from "@/components/ui";
import { formatBytes } from "@/lib/format-bytes";
import { formatTime } from "@/lib/format-time";
import { useBrowserTimeZone } from "@/lib/use-browser-time-zone";
import { BackupSyncControlPanel } from "./backup-sync-control-panel";
import {
  type BackupControlRequest,
  type BackupObjectPage,
  type BackupStatusResponse,
  objectStatusLabel,
  sourceTableLabel,
} from "./backup-types";

function BackupObjectsTable({
  objects,
  loading,
  timeZone,
  statusFilter,
  tableFilter,
  searchQuery,
  offset,
  limit,
  failedCount,
  retryDisabled,
  busyAction,
  onRetryFailed,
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
  failedCount: number;
  retryDisabled: boolean;
  busyAction: string;
  onRetryFailed: () => void;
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
        {failedCount > 0 ? (
          <button
            className="button secondary"
            type="button"
            disabled={retryDisabled}
            onClick={onRetryFailed}
          >
            {busyAction === "retry" ? "重置中…" : "重试失败项"}
          </button>
        ) : null}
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
  onToggleSync,
  onUpdateControl,
  onRetryFailed,
  onGoSettings,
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
  onToggleSync: (nextEnabled: boolean) => void;
  onUpdateControl: (body: BackupControlRequest) => void;
  onRetryFailed: () => void;
  onGoSettings: () => void;
}) {
  const timeZone = useBrowserTimeZone();
  if (!status.enabled) {
    const title = status.s3Configured ? "请先完成主加密密钥配置" : "尚未配置 S3 远程存储";
    const description = status.s3Configured
      ? "S3 远程存储已连接。请前往「存储与配置」生成或填入 32 字节主加密密钥，即可开启加密同步与一键重建。"
      : "请先在「存储与配置」中填写 S3 对象存储连接信息并测试通过，再配置主加密密钥与同步策略（无需重启服务）。";
    return (
      <EmptyState
        title={title}
        description={description}
        action={
          <button className="button" type="button" onClick={onGoSettings}>
            前往存储与配置
          </button>
        }
      />
    );
  }

  const backlogCount = status.summary.pending.count + status.summary.uploading.count;

  return (
    <div className="backup-stack">
      <div className="kpi-grid">
        <Kpi label="已同步文件" value={status.summary.synced.count} note={`累计 ${formatBytes(status.summary.synced.bytes)}`} tone="cyan" />
        <Kpi label="待同步 / 同步中" value={backlogCount} note={`剩余 ${formatBytes(status.sync.remainingBytes)}`} tone="purple" />
        <Kpi
          label="失败待重试"
          value={status.summary.failed.count}
          note={status.summary.failed.count > 0 ? `涉及 ${formatBytes(status.summary.failed.bytes)}` : "无异常"}
          tone="amber"
        />
        <Kpi label="远端待清理" value={status.summary.deleted.count} note={`宽限 ${status.gcGraceDays} 天 · ${formatBytes(status.summary.deleted.bytes)}`} tone="slate" />
      </div>

      <BackupSyncControlPanel
        status={status}
        timeZone={timeZone}
        busyAction={busyAction}
        onToggleSync={onToggleSync}
        onUpdateControl={onUpdateControl}
      />

      <BackupObjectsTable
        objects={objects}
        loading={objectsLoading}
        timeZone={timeZone}
        statusFilter={statusFilter}
        tableFilter={tableFilter}
        searchQuery={searchQuery}
        offset={offset}
        limit={limit}
        failedCount={status.summary.failed.count}
        retryDisabled={busyAction !== "" || status.task.status === "running" || !status.sync.enabled}
        busyAction={busyAction}
        onRetryFailed={onRetryFailed}
        onStatusFilterChange={onStatusFilterChange}
        onTableFilterChange={onTableFilterChange}
        onSearchChange={onSearchChange}
        onPageChange={onPageChange}
      />
    </div>
  );
}

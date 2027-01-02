"use client";
import { useState } from "react";
import Link from "next/link";
import { BrowserTime } from "@/components/browser-time";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { StatusBadge } from "@/components/ui";
import { formatBytes } from "@/lib/format-bytes";
import type { AdminSearchStatus, EmbeddingControlInput, EmbeddingFailureItem } from "./api";

function IndexStatusBadge({
  workerRunning,
  indexingEnabled,
}: {
  workerRunning: boolean;
  indexingEnabled: boolean;
}) {
  if (workerRunning) {
    return <StatusBadge tone="info">后台同步中</StatusBadge>;
  }
  return indexingEnabled ? (
    <StatusBadge tone="good">自动同步已开启</StatusBadge>
  ) : (
    <StatusBadge tone="warn">自动同步已暂停</StatusBadge>
  );
}

function IndexStatsGrid({
  stats,
  generation,
}: {
  stats: AdminSearchStatus["stats"];
  generation: number;
}) {
  return (
    <div className="search-stats-grid">
      <div className="search-stat-card is-good">
        <span>已就绪</span>
        <strong>{stats.readyCount}</strong>
      </div>
      <div className="search-stat-card">
        <span>待构建</span>
        <strong>{stats.pendingCount}</strong>
      </div>
      <div className={`search-stat-card${stats.staleCount > 0 ? " is-warn" : ""}`}>
        <span>待更新</span>
        <strong>{stats.staleCount}</strong>
      </div>
      <div className={`search-stat-card${stats.failedCount > 0 ? " is-bad" : ""}`}>
        <span>失败</span>
        <strong>{stats.failedCount}</strong>
      </div>
      <div className="search-stat-card">
        <span>探测维度</span>
        <strong>{stats.detectedDimensions > 0 ? `${stats.detectedDimensions} 维` : "—"}</strong>
      </div>
      <div className="search-stat-card">
        <span>内存占用</span>
        <strong title={`${stats.memoryBytes} bytes`}>
          {formatBytes(stats.memoryBytes)}
        </strong>
      </div>
      <div className="search-stat-card">
        <span>重建代际</span>
        <strong>#{generation}</strong>
      </div>
      <div className="search-stat-card is-time">
        <span>最近同步</span>
        <strong>
          {stats.lastSyncedAtMs ? <BrowserTime value={stats.lastSyncedAtMs} format="compact" /> : "—"}
        </strong>
      </div>
    </div>
  );
}

function progressToneClass(failedCount: number, percent: number, total: number): string {
  if (failedCount > 0) {
    return " is-warn";
  }
  return percent >= 100 && total > 0 ? " is-good" : "";
}

export function EmbeddingIndexPanel({
  status,
  busyAction,
  onUpdateControl,
  onReindex,
  onPurge,
}: {
  status: AdminSearchStatus;
  busyAction: string;
  onUpdateControl: (body: EmbeddingControlInput) => Promise<boolean>;
  onReindex: (force: boolean) => Promise<boolean>;
  onPurge: () => Promise<boolean>;
}) {
  const [confirmForceOpen, setConfirmForceOpen] = useState(false);
  const [confirmPurgeOpen, setConfirmPurgeOpen] = useState(false);

  const { stats, control, recentFailures } = status;
  const total = stats.totalPublished;
  const percent = total > 0 ? Math.min(100, Math.round((stats.readyCount / total) * 100)) : 0;
  const progressTone = progressToneClass(stats.failedCount, percent, total);
  const disabled = busyAction !== "";

  async function handleConfirmForce() {
    if (await onReindex(true)) {
      setConfirmForceOpen(false);
    }
  }

  async function handleConfirmPurge() {
    if (await onPurge()) {
      setConfirmPurgeOpen(false);
    }
  }

  const controlLabel =
    busyAction === "control"
      ? "更新中…"
      : control.indexingEnabled
        ? "暂停后台同步"
        : "开启后台同步";

  return (
    <section className="panel" aria-label="向量索引状态与控制">
      <div className="panel-head">
        <div>
          <div className="search-admin-head-row">
            <h2>2. 向量索引状态与控制</h2>
            <IndexStatusBadge
              workerRunning={stats.workerRunning}
              indexingEnabled={control.indexingEnabled}
            />
          </div>
          <p>
            仅对已发布游戏构建内存与 PostgreSQL 向量索引（不含待审核条目）；内容变更时事件驱动实时增量更新。
          </p>
        </div>
      </div>

      <div className="panel-body search-admin-stack">
        <div className="search-progress-card">
          <div className="search-progress-head">
            <strong>向量覆盖进度</strong>
            <span className="search-progress-meta">
              {stats.readyCount} / {total} ({percent}%)
            </span>
          </div>
          <div
            className="search-progress-track"
            role="progressbar"
            aria-label="向量索引进度"
            aria-valuemin={0}
            aria-valuemax={Math.max(total, 1)}
            aria-valuenow={stats.readyCount}
          >
            <div
              className={`search-progress-fill${progressTone}`}
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>

        <IndexStatsGrid stats={stats} generation={control.generation} />

        <div className="search-actions-row">
          <button
            type="button"
            className={control.indexingEnabled ? "button secondary" : "button"}
            disabled={disabled || !status.configured}
            onClick={() => void onUpdateControl({ indexingEnabled: !control.indexingEnabled })}
          >
            {controlLabel}
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={disabled || !status.configured}
            onClick={() => void onReindex(false)}
          >
            {busyAction === "reindex" ? "触发中…" : "增量补齐"}
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={disabled || !status.configured}
            onClick={() => setConfirmForceOpen(true)}
          >
            {busyAction === "reindex-force" ? "触发中…" : "全量重建"}
          </button>
          <button
            type="button"
            className="button danger"
            disabled={disabled}
            onClick={() => setConfirmPurgeOpen(true)}
          >
            {busyAction === "purge" ? "清空中…" : "清空向量"}
          </button>
        </div>

        <FailuresDisclosure failures={recentFailures} />
      </div>

      <ConfirmDialog
        open={confirmForceOpen}
        busy={busyAction === "reindex-force"}
        title="强制全量重建向量索引"
        description={`将递增重建代际并重新计算全部 ${total} 款已发布游戏的向量，可能产生额外的 Embedding API 请求消耗。`}
        confirmLabel="确认全量重建"
        onCancel={() => setConfirmForceOpen(false)}
        onConfirm={() => void handleConfirmForce()}
      />

      <ConfirmDialog
        open={confirmPurgeOpen}
        tone="danger"
        busy={busyAction === "purge"}
        title="清空向量索引"
        description="将清空数据库中所有已存储的游戏向量并立即释放内存向量矩阵，清空期间语义搜索将自动降级为多字段词法检索。"
        confirmLabel="确认清空向量"
        onCancel={() => setConfirmPurgeOpen(false)}
        onConfirm={() => void handleConfirmPurge()}
      />
    </section>
  );
}

function FailuresDisclosure({ failures }: { failures: EmbeddingFailureItem[] }) {
  return (
    <details className="search-failures-details">
      <summary>最近失败记录（{failures.length}）</summary>
      {failures.length === 0 ? (
        <div className="search-debug-empty">当前没有失败的向量构建记录。</div>
      ) : (
        <div className="search-failures-table-wrap">
          <table className="search-failures-table">
            <thead>
              <tr>
                <th>游戏</th>
                <th>重试次数</th>
                <th>错误信息</th>
                <th>更新时间</th>
                <th>下次重试</th>
              </tr>
            </thead>
            <tbody>
              {failures.map((item) => (
                <tr key={item.gameId}>
                  <td>
                    <Link href={`/admin/games/${item.gameId}`} prefetch={false}>
                      {item.title}
                    </Link>
                  </td>
                  <td>{item.attemptCount}</td>
                  <td className="search-error-cell">{item.lastError}</td>
                  <td>
                    <BrowserTime value={item.updatedAtMs} />
                  </td>
                  <td>
                    {item.nextRetryAtMs > 0 ? <BrowserTime value={item.nextRetryAtMs} /> : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

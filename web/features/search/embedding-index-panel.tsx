"use client";
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { AppIcon } from "@/components/app-icon";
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

function SyncSplitButton({
  indexingEnabled,
  configured,
  busyAction,
  onToggleSync,
  onIncrementalReindex,
  onOpenForceConfirm,
  onOpenPurgeConfirm,
}: {
  indexingEnabled: boolean;
  configured: boolean;
  busyAction: string;
  onToggleSync: () => void;
  onIncrementalReindex: () => void;
  onOpenForceConfirm: () => void;
  onOpenPurgeConfirm: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  const disabled = busyAction !== "";
  const isMenuVisible = menuOpen && !disabled;

  useEffect(() => {
    if (!isMenuVisible) {
      return;
    }
    function handleOutside(event: Event) {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) {
        setMenuOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", handleOutside);
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("click", handleOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handleOutside);
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("click", handleOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isMenuVisible]);

  const controlLabel =
    busyAction === "control"
      ? "更新中…"
      : indexingEnabled
        ? "暂停同步"
        : "开启后台同步";

  function handlePrimaryClick() {
    setMenuOpen(false);
    onToggleSync();
  }

  function handleMenuAction(action: () => void) {
    setMenuOpen(false);
    action();
  }

  return (
    <div
      ref={containerRef}
      className={`search-split-btn${indexingEnabled ? "" : " is-primary"}${isMenuVisible ? " is-open" : ""}`}
      role="group"
      aria-label="向量同步操作"
    >
      <button
        type="button"
        className="search-split-main"
        disabled={disabled || !configured}
        onClick={handlePrimaryClick}
      >
        {controlLabel}
      </button>
      <button
        ref={triggerRef}
        type="button"
        className="search-split-trigger"
        aria-haspopup="menu"
        aria-expanded={isMenuVisible}
        aria-controls={isMenuVisible ? menuId : undefined}
        aria-label="更多向量操作"
        disabled={disabled}
        onClick={() => setMenuOpen((prev) => !prev)}
      >
        <AppIcon name="chevron-down" className="search-split-chevron" />
      </button>

      {isMenuVisible ? (
        <div id={menuId} className="search-split-menu" role="menu" aria-label="更多向量操作">
          <button
            type="button"
            role="menuitem"
            className="search-split-menu-item"
            disabled={disabled || !configured}
            onClick={() => handleMenuAction(onIncrementalReindex)}
          >
            增量补齐
          </button>
          <button
            type="button"
            role="menuitem"
            className="search-split-menu-item"
            disabled={disabled || !configured}
            onClick={() => handleMenuAction(onOpenForceConfirm)}
          >
            全量重建
          </button>
          <div className="search-split-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="search-split-menu-item is-danger"
            disabled={disabled}
            onClick={() => handleMenuAction(onOpenPurgeConfirm)}
          >
            清空向量
          </button>
        </div>
      ) : null}
    </div>
  );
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

  return (
    <section className="panel search-index-panel" aria-label="向量同步状态">
      <div className="panel-head">
        <div>
          <div className="search-admin-head-row">
            <h2>向量同步状态</h2>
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
        <div className="search-progress-row">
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

          <SyncSplitButton
            indexingEnabled={control.indexingEnabled}
            configured={status.configured}
            busyAction={busyAction}
            onToggleSync={() => void onUpdateControl({ indexingEnabled: !control.indexingEnabled })}
            onIncrementalReindex={() => void onReindex(false)}
            onOpenForceConfirm={() => setConfirmForceOpen(true)}
            onOpenPurgeConfirm={() => setConfirmPurgeOpen(true)}
          />
        </div>

        <IndexStatsGrid stats={stats} generation={control.generation} />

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

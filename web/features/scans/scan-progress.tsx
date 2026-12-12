"use client";
import Link from "next/link";
import { useState } from "react";
import { api, result } from "@/lib/api/client";
import type { Schema } from "@/lib/api/types";
import { isScanRunning, useScanPolling } from "./use-scan-polling";
import { ResourceState } from "@/components/resource-state";
import { BrowserTime } from "@/components/browser-time";
import { AppIcon } from "@/components/app-icon";
import styles from "./scan.module.css";
import { useToast } from "@/components/toast-provider";
import { scanErrorMessage } from "./scan-error";

type ScanFilter = "all" | "active" | "failed";
const DEFAULT_VISIBLE_HISTORY = 8;

export function scanDestination(type: "game" | "bios", scanId: string) {
  return type === "game" ? `/admin/reviews?scanId=${encodeURIComponent(scanId)}` : "/admin/bios";
}

async function load(signal: AbortSignal) {
  return result(await api.GET("/api/v1/admin/scans", { signal, params: { query: { limit: 100, offset: 0 } } }));
}

function hasRunningScan(data: Awaited<ReturnType<typeof load>>) {
  return data.items.some(isScanRunning);
}

function hasScanIssue(scan: Schema<"ScanProgress">) {
  return scan.status === "failed" || scan.failedCount > 0 || Boolean(scan.error);
}

const labels: Record<Schema<"ScanProgress">["status"], string> = {
  pending: "等待扫描",
  running: "扫描中",
  completed: "已完成",
  cancelled: "已取消",
  failed: "已中断",
};

export function ScanProgressList({ revision = 0 }: { revision?: number }) {
  const { notify } = useToast();
  const scans = useScanPolling(load, hasRunningScan, revision);
  const [filter, setFilter] = useState<ScanFilter>("all");
  const [expanded, setExpanded] = useState(false);

  async function cancel(scanId: string) {
    try {
      result(
        await api.POST("/api/v1/admin/scans/{scanId}/cancel", {
          params: { path: { scanId } },
        }),
      );
      scans.reload();
      notify({ tone: "good", message: "扫描已取消。" });
    } catch (failure) {
      notify({
        tone: "bad",
        message: failure instanceof Error ? failure.message : "取消失败。",
      });
    }
  }

  const allItems = scans.data?.items ?? [];
  const activeCount = allItems.filter(isScanRunning).length;
  const failedCount = allItems.filter(hasScanIssue).length;

  return (
    <section className={styles.progress}>
      <header className={styles.progressHeader}>
        <div>
          <h2>当前扫描进度</h2>
          <p>
            扫描离开页面后仍会继续。游戏扫描进入统一待审核，BIOS
            扫描查看当前安装。
          </p>
        </div>
        <div className={styles.progressActions}>
          {allItems.length > 0 ? (
            <ScanFilterTabs
              filter={filter}
              total={allItems.length}
              activeCount={activeCount}
              failedCount={failedCount}
              onSelect={(next) => {
                setFilter(next);
                setExpanded(false);
              }}
            />
          ) : null}
          <button type="button" className="button secondary" onClick={scans.reload}>刷新进度</button>
        </div>
      </header>
      <ResourceState resource={scans}>
        {(data) => (
          <ScanProgressItems
            items={data.items}
            filter={filter}
            expanded={expanded}
            onToggleExpand={() => setExpanded((value) => !value)}
            onCancel={(id) => void cancel(id)}
          />
        )}
      </ResourceState>
    </section>
  );
}

function ScanFilterTabs({
  filter,
  total,
  activeCount,
  failedCount,
  onSelect,
}: {
  filter: ScanFilter;
  total: number;
  activeCount: number;
  failedCount: number;
  onSelect: (next: ScanFilter) => void;
}) {
  return (
    <div className={styles.filterTabs} role="tablist" aria-label="扫描任务筛选">
      <button type="button" role="tab" className="button secondary option-tab" aria-selected={filter === "all"} onClick={() => onSelect("all")}>
        全部 {total}
      </button>
      <button type="button" role="tab" className="button secondary option-tab" aria-selected={filter === "active"} onClick={() => onSelect("active")}>
        进行中 {activeCount}
      </button>
      <button type="button" role="tab" className="button secondary option-tab" aria-selected={filter === "failed"} onClick={() => onSelect("failed")}>
        含失败 {failedCount}
      </button>
    </div>
  );
}

function ScanProgressItems({
  items,
  filter,
  expanded,
  onToggleExpand,
  onCancel,
}: {
  items: Schema<"ScanProgress">[];
  filter: ScanFilter;
  expanded: boolean;
  onToggleExpand: () => void;
  onCancel: (id: string) => void;
}) {
  if (!items.length) {
    return <p className="panel compact-empty">暂无扫描任务。</p>;
  }
  const filtered = items.filter((item) => matchesFilter(item, filter));
  if (!filtered.length) {
    const emptyText = filter === "active" ? "当前没有进行中的扫描任务。" : "暂无包含失败项的扫描记录。";
    return <p className="panel compact-empty">{emptyText}</p>;
  }
  const active = filtered.filter(isScanRunning);
  const terminal = filtered.filter((item) => !isScanRunning(item));
  const ordered = [...active, ...terminal];
  const visibleLimit = Math.max(DEFAULT_VISIBLE_HISTORY, active.length);
  const visible = expanded ? ordered : ordered.slice(0, visibleLimit);
  const hiddenCount = ordered.length - visible.length;

  return (
    <div className={styles.progressList}>
      {visible.map((scan) => (
        <ScanRow key={scan.id} scan={scan} onCancel={onCancel} />
      ))}
      {ordered.length > visibleLimit ? (
        <div className={styles.expandBar}>
          <button type="button" className="button secondary" onClick={onToggleExpand}>
            {expanded ? "收起历史记录" : `展开其余 ${hiddenCount} 条历史记录`}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ScanRow({ scan, onCancel }: { scan: Schema<"ScanProgress">; onCancel: (id: string) => void }) {
  const isGame = scan.scanType === "game";
  const tone = scanTone(scan);
  const running = isScanRunning(scan);
  return (
    <article className={`${styles.progressRow} ${tone.rowClass}`}>
      <Link href={scanDestination(scan.scanType, scan.id)}>
        <div className={styles.rowMain}>
          <span className={`${styles.rowIcon} ${isGame ? styles.rowIconGame : styles.rowIconBios}`} aria-hidden="true">
            <AppIcon name={isGame ? "folder" : "chip"} />
          </span>
          <div className={styles.rowCopy}>
            <h3>
              <strong>{isGame ? "游戏扫描" : "BIOS扫描"}</strong>
              <span className={`status ${tone.badge}`}>{labels[scan.status]}</span>
            </h3>
            <p>
              更新时间 · <BrowserTime value={scan.updatedAtMs} />
            </p>
            {scan.error ? <p className={styles.rowError} role="alert">{scanErrorMessage(scan.error)}</p> : null}
          </div>
        </div>
        <div className={styles.counts}>
          <div>
            <small>{isGame ? "总游戏数" : "总要求数"}</small>
            <strong>{scan.totalKnown ? scan.totalCount : "发现中"}</strong>
          </div>
          <div>
            <small>{isGame ? "已扫描" : "已处理"}</small>
            <strong>{scan.processedCount}</strong>
          </div>
          <div>
            <small>{isGame ? "已导入" : "已补齐"}</small>
            <strong className={scan.importedCount > 0 ? styles.countGood : undefined}>{scan.importedCount}</strong>
          </div>
          <div>
            <small>已跳过</small>
            <strong>{scan.skippedCount}</strong>
          </div>
          <div>
            <small>失败</small>
            <strong className={scan.failedCount > 0 ? styles.countBad : undefined}>{scan.failedCount}</strong>
          </div>
        </div>
        <span className={styles.rowArrow} aria-hidden="true"><AppIcon name="arrow-right" /></span>
      </Link>
      {running ? (
        <button className="button secondary" onClick={() => onCancel(scan.id)}>
          取消
        </button>
      ) : null}
    </article>
  );
}

function matchesFilter(scan: Schema<"ScanProgress">, filter: ScanFilter) {
  if (filter === "active") { return isScanRunning(scan); }
  if (filter === "failed") { return hasScanIssue(scan); }
  return true;
}

function scanTone(scan: Schema<"ScanProgress">) {
  if (isScanRunning(scan)) { return { rowClass: styles.toneRunning, badge: "neutral" }; }
  if (scan.status === "failed") { return { rowClass: styles.toneFailed, badge: "bad" }; }
  if (scan.failedCount > 0 || scan.error) { return { rowClass: styles.toneWarn, badge: "warn" }; }
  if (scan.status === "completed") { return { rowClass: styles.toneCompleted, badge: "good" }; }
  return { rowClass: styles.toneCancelled, badge: "neutral" };
}
